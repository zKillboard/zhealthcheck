// Just the Cloudflare calls. Which IPs belong in DNS is decided in reconcile.js.
function createCloudflare(config) {
	const base = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(config.zone)}/dns_records`;
	// All requests use the same zone, token, and ten-second deadline.
	// Let failures bubble up; the monitor retries on the next health cycle.
	async function request(method, suffix = '', body) {
		const response = await fetch(base + suffix, {
			method,
			headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(10000),
		});
		const data = await response.json();
		// An HTTP response alone does not mean the DNS operation worked. Check
		// Cloudflare's success flag too before telling the caller it succeeded.
		if (!response.ok || data.success !== true) {
			throw new Error(`Cloudflare ${method} failed (HTTP ${response.status}): ${JSON.stringify(data.errors || [])}`);
		}
		return data;
	}
	return {
		// Fetch current records before making changes. Do not trust a cached list
		// from a previous cycle; someone may have edited DNS in the meantime.
		async list() {
			const records = [];
			let page = 1;
			let pages;
			// Follow every page so we do not overlook a record that already exists.
			do {
				const query = new URLSearchParams({ name: config.recordName, type: 'A', per_page: '100', page: String(page) });
				const data = await request('GET', `?${query}`);
				// Double-check the name and type locally. Leave other DNS names alone.
				records.push(...data.result.filter(record => record.type === 'A' && record.name.toLowerCase() === config.recordName.toLowerCase()));
				pages = data.result_info?.total_pages || 1;
			} while (++page <= pages);
			return records;
		},
		// New backends go behind the Cloudflare proxy, just like the rest of the site.
		async add(ip) {
			await request('POST', '', { type: 'A', name: config.recordName, content: ip, ttl: 300, proxied: true });
		},
		// Delete the specific record returned by list(), not every record for an IP.
		async remove(id) {
			await request('DELETE', `/${encodeURIComponent(id)}`);
		},
	};
}

module.exports = { createCloudflare };
