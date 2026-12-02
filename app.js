const { setTimeout: sleep } = require('node:timers/promises');
const { readConfig } = require('./lib/config');
const { probe } = require('./lib/health-check');
const { createCloudflare } = require('./lib/cloudflare');
const { GRACE_MS, updateHealth, reconcile } = require('./lib/reconcile');

// All console output comes through here, including errors.
// Stamp each line separately so multiline errors still make sense in the logs.
function logMessage(message, output = console.log) {
	const timestamp = new Date().toISOString();
	for (const line of String(message).split(/\r\n|\r|\n/)) {
		output(`${timestamp} — ${line}`);
	}
}

// One webhook message per cycle, after the DNS work is done.
// No webhook configured, or nothing changed? Nothing to send.
async function notify(url, messages) {
	if (!url || !messages.length) return;
	try {
		// Discord caps messages at 2,000 characters. Also give up after five seconds;
		// a stuck webhook should not hold up the next round of health checks.
		const response = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ username: 'zKillBot', content: messages.join('\n').slice(0, 2000) }),
			signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		// Finish reading the response so the connection can be reused.
		await response.arrayBuffer();
	} catch (error) {
		logMessage(`Webhook failed: ${error.message}`, console.error);
	}
}

// Keep health and DNS scheduling state between cycles. A restart starts fresh.
function createMonitor(config) {
	const dns = createCloudflare(config);
	// No healthy flag yet means we have not checked this server. That is different
	// from a server we have checked and know is unhealthy.
	const states = new Map(config.servers.map(server => [server.ip, { failures: 0, primary: false }]));
	let allDown;
	// Remember the state from the last successful reconciliation, not just the
	// last attempt. Failed Cloudflare calls still need another try.
	let lastDNSState;
	let nextDNSRefresh = 0;
	return async function cycle() {
		const messages = [];
		// Changes go to both the log and the webhook. Routine status stays in the log.
		const report = message => { logMessage(message); messages.push(message); };
		// Check everyone at once. One dead backend should not make us wait three
		// seconds before even starting the check on the next one.
		const results = await Promise.all(config.servers.map(server => probe(server, config)));
		const timestamp = Date.now();
		config.servers.forEach((server, index) => {
			const state = states.get(server.ip);
			if (updateHealth(state, results[index], timestamp)) {
				const status = state.inactive ? 'no longer providing services' : state.healthy ? 'healthy' : 'unhealthy';
				report(`${state.healthy ? '✅' : '❌'} ${server.name} is ${status}.`);
			}
			// Log failed probes even before the three-failure threshold is reached.
			// This is where a 502 or timeout shows up instead of just "unhealthy".
			if (!results[index].ok) {
				logMessage(`⚠️ ${server.name} (${server.ip}): ${results[index].reason}; ${state.failures} consecutive failed probe(s).`);
			}
		});
		// This count includes the failure tolerance: one bad probe does not take
		// a previously healthy server out of rotation.
		const healthyCount = [...states.values()].filter(state => state.healthy).length;
		// Alert once when everything goes down, then once when something comes back.
		if (healthyCount === 0 && allDown !== true) report('❌ All servers are down! Only explicitly inactive backends will be removed from DNS.');
		if (healthyCount > 0 && allDown === true) report('✅ At least one server has recovered.');
		allDown = healthyCount === 0;
		// These are the things that can change what belongs in DNS.
		// The grace flag flips once when the 30 seconds are up, so removal gets
		// another pass even if the server stays unhealthy the whole time.
		const dnsState = JSON.stringify([...states.values()].map(state => [
			state.healthy, state.primary, state.inactive,
			!state.healthy && timestamp - state.unhealthySince >= GRACE_MS,
		]));
		// Otherwise leave Cloudflare alone until the five-minute refresh. That
		// refresh catches manual edits or records changed by something else.
		if (dnsState !== lastDNSState || timestamp >= nextDNSRefresh) {
			// Leave this at zero on any failure. The next health cycle will retry,
			// including when some DNS writes worked and others did not.
			nextDNSRefresh = 0;
			try {
				if (await reconcile(config.servers, states, dns, timestamp, report)) {
					lastDNSState = dnsState;
					nextDNSRefresh = Date.now() + 5 * 60_000;
				}
			} catch (error) {
				logMessage(`DNS reconciliation failed: ${error.message}`);
			}
		}
		logMessage(`${healthyCount}/${config.servers.length} healthy`);
		// DNS first, notifications second.
		await notify(config.webhook, messages);
	};
}

// Load settings once, then keep checking until the process is stopped.
async function main() {
	// A .env file is optional; the supervisor can supply the environment instead.
	try { process.loadEnvFile(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
	const config = readConfig();
	const cycle = createMonitor(config);
	logMessage(`Monitoring ${config.servers.length} servers for ${config.recordName}; interval ${config.intervalMs / 1000}s`);
	// Wait for the whole cycle before sleeping. No overlapping DNS updates.
	while (true) {
		await cycle();
		await sleep(config.intervalMs);
	}
}

// Bad startup config or an unexpected fatal error should exit with a failure
// status so the process supervisor can see it.
main().catch(error => { logMessage(error.message, console.error); process.exitCode = 1; });
