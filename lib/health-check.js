const https = require('node:https');

// Check one backend. Always return a result, including on network errors, so
// one broken server does not cancel the checks for all the others.
function probe(server, config) {
	return new Promise(resolve => {
		let req;
		let response;
		let settled = false;
		// A request can error, abort, and close in quick succession. Only the first
		// result counts. Clean up the timer and connection either way.
		const finish = result => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(result);
			response?.destroy();
			req?.destroy();
		};
		// A wall-clock deadline also bounds connecting and slow, trickling bodies.
		const timer = setTimeout(() => finish({ ok: false, reason: 'Timed out after 3 seconds' }), 3000);
		try {
			// Connect directly to this IP. Asking public DNS would just check whichever
			// backend Cloudflare picks, which tells us nothing about this server.
			req = https.request({
				hostname: server.ip,
				port: config.healthUrl.port || 443,
				path: config.healthUrl.pathname + config.healthUrl.search,
				method: 'GET',
				// SNI selects the TLS site; Host selects the HTTP site on that backend.
				servername: config.host,
				headers: { Host: config.host, 'User-Agent': 'zkill healthcheck agent', Accept: '*/*' },
				rejectUnauthorized: false, // Backends may use self-signed certificates.
				// Open a fresh connection for each probe.
				agent: false,
			}, res => {
				response = res;
				// Errors can happen after headers arrive too. A half-written response
				// is a failure, not a healthy server or a promise that waits forever.
				res.on('error', error => finish({ ok: false, reason: error.message }));
				res.on('aborted', () => finish({ ok: false, reason: 'Response aborted' }));
				res.on('close', () => finish({ ok: false, reason: 'Response closed before completion' }));
				// Some sockets report IPv4 addresses with an IPv6 prefix. Normalize that
				// before checking that we really reached the configured backend.
				const address = res.socket?.remoteAddress?.replace(/^::ffff:/, '');
				if (address !== server.ip) return finish({ ok: false, reason: `Unexpected remote address: ${address}` });
				// Being online is not enough: nginx can answer while its upstream is down.
				// Only a 200 passes. Redirects, 502s, etc. are failed health checks.
				if (res.statusCode !== 200) return finish({ ok: false, reason: `HTTP ${res.statusCode} ${res.statusMessage || ''}`.trim() });
				let body = '';
				res.setEncoding('utf8');
				// The health response should be tiny. Cap it so a bad endpoint cannot
				// keep filling memory while we wait for the request deadline.
				res.on('data', chunk => {
					body += chunk;
					if (body.length > 1024 * 1024) finish({ ok: false, reason: 'Response exceeds 1 MiB' });
				});
				res.on('end', () => {
					// If supplied, the active flag must be boolean true.
					let data;
					try { data = JSON.parse(body); } catch { /* Plain HTTP 200 pages are supported. */ }
					if (data != null && Object.hasOwn(data, 'systemActive') && data.systemActive !== true) {
						return finish({ ok: false, inactive: true, reason: 'systemActive is not true' });
					}
					finish({ ok: true, primary: data?.isMongoPrimary === true });
				});
			});
			// Connection refused, TLS problems, resets before a response, etc.
			req.on('error', error => finish({ ok: false, reason: error.code || error.message }));
			req.end();
		} catch (error) {
			finish({ ok: false, reason: error.message });
		}
	});
}

module.exports = { probe };
