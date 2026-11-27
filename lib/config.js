const { isIPv4 } = require('node:net');

// Read and validate everything before we start touching DNS.
function readConfig() {
	const env = process.env;
	// Treat an empty or whitespace-only setting as missing too.
	const required = name => {
		if (!env[name]?.trim()) throw new Error(`Missing environment variable: ${name}`);
		return env[name].trim();
	};
	// These are the origin IPs we actually probe, not the public Cloudflare IPs.
	const servers = JSON.parse(required('servers'));
	if (!Array.isArray(servers) || !servers.length) throw new Error('servers must be a non-empty JSON array');
	// IPs identify health state and DNS records; names identify servers in logs.
	// Duplicates would make it unclear which server we are dealing with.
	const names = new Set();
	const ips = new Set();
	for (const server of servers) {
		if (typeof server?.name !== 'string' || !server.name.trim() || !isIPv4(server.ip)) {
			throw new Error('Each server needs a name and an IPv4 address');
		}
		if (names.has(server.name) || ips.has(server.ip)) throw new Error('Server names and IPs must be unique');
		names.add(server.name);
		ips.add(server.ip);
	}
	// The URL supplies the port and path. The probe connects to each server IP
	// and uses spoof_host for Host/SNI, rather than resolving this URL hostname.
	const healthUrl = new URL(required('health_check_url'));
	if (healthUrl.protocol !== 'https:') throw new Error('health_check_url must use HTTPS');
	// This is the pause after a completed cycle, not a fixed wall-clock schedule.
	// Reject junk instead of quietly turning something like "20blah" into 20.
	const intervalSeconds = Number(env.interval_seconds ?? 10);
	if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0 || intervalSeconds > 86400) {
		throw new Error('interval_seconds must be greater than zero and at most 86400');
	}
	// Keep the rest of the app out of process.env. Sort once so logs and DNS
	// operations use a consistent server order.
	return {
		servers: servers.sort((a, b) => a.name.localeCompare(b.name)),
		healthUrl,
		host: required('spoof_host'),
		intervalMs: intervalSeconds * 1000,
		token: required('CF_API_TOKEN'),
		zone: required('CF_ZONE_ID'),
		recordName: required('CF_RECORD_NAME'),
		webhook: env.WEBHOOK_URL || null,
	};
}

module.exports = { readConfig };
