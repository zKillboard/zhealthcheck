// Ordinary failures get another 30 seconds before removal.
const GRACE_MS = 30_000;

// Turn a single probe result into the health state used for DNS decisions.
function updateHealth(state, result, now) {
	const previous = state.healthy;
	const wasInactive = state.inactive === true;
	// Once explicitly inactive, stay excluded until a successful probe.
	if (result.inactive) state.inactive = true;
	else if (result.ok) state.inactive = false;
	// One success clears the failure streak and restores health immediately.
	state.failures = result.ok ? 0 : state.failures + 1;
	// A failed probe does not tell us anything about the Mongo role. Keep the
	// last known role while the failure tolerance is still keeping it healthy.
	if (result.ok) state.primary = result.primary;
	// A previously healthy server gets two failed probes before being marked
	// down on the third. An untested server has to pass before we trust it.
	state.healthy = !state.inactive && (result.ok || (previous === true && state.failures < 3));
	// Start the grace clock once, including an initial failed probe. Resetting
	// it on every failure would mean the grace period never expires.
	if (!state.healthy && previous !== false) state.unhealthySince = now;
	// Tell the caller about changes, but do not announce every server at startup.
	return previous !== undefined && (previous !== state.healthy || wasInactive !== (state.inactive === true));
}

// Bring DNS into line with the current health state. Return false if any write
// failed so the caller knows to retry next cycle. Read failures throw instead.
async function reconcile(servers, states, dns, now, report) {
	const healthy = servers.filter(server => states.get(server.ip).healthy);
	// Keep web traffic off the Mongo primary when a healthy secondary is available.
	// If the only healthy choices are primaries, use them.
	const secondaries = healthy.filter(server => !states.get(server.ip).primary);
	const desired = secondaries.length ? secondaries : healthy;
	// Everyone down? Keep existing DNS unless a backend is explicitly inactive.
	if (!desired.length && !servers.some(server => states.get(server.ip).inactive)) return true;

	// Read what is actually assigned now. No DNS writes happen before this succeeds.
	const records = await dns.list();
	let success = true;
	const assigned = new Set(records.map(record => record.content));
	// Add every missing replacement before considering any removals.
	for (const server of desired) {
		if (assigned.has(server.ip)) continue;
		try {
			await dns.add(server.ip);
			// Count it as assigned only after Cloudflare confirms the addition.
			assigned.add(server.ip);
			report(`📈 ${server.name} added to DNS rotation.`);
		} catch (error) {
			success = false;
			report(`❌ Could not add ${server.name}: ${error.message}`);
		}
	}
	// Ordinary removals require a healthy replacement. Explicitly inactive
	// backends must be removed even when additions fail or everyone is down.
	const hasReplacement = desired.some(server => assigned.has(server.ip));
	const desiredIPs = new Set(desired.map(server => server.ip));
	const byIP = new Map(servers.map(server => [server.ip, server]));
	for (const record of records) {
		const server = byIP.get(record.content);
		// Unknown IPs are not ours to manage. Desired IPs need to stay assigned.
		if (!server || desiredIPs.has(server.ip)) continue;
		const state = states.get(server.ip);
		// Unhealthy servers wait out their grace period. A healthy primary can
		// come out immediately once a preferred secondary is assigned.
		if (!state.inactive) {
			if (!hasReplacement) continue;
			if (!state.healthy && now - state.unhealthySince < GRACE_MS) continue;
		}
		try {
			await dns.remove(record.id);
			report(`📉 ${server.name} removed from DNS rotation.`);
		} catch (error) {
			success = false;
			report(`❌ Could not remove ${server.name}: ${error.message}`);
		}
	}
	// Partial failure still means retry, even if some additions or removals worked.
	return success;
}

module.exports = { GRACE_MS, updateHealth, reconcile };
