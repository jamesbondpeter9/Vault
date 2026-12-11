const VideoPlayer = {
    _urlHealthCache: new Map(),
    _activeAssessments: new Map(),

    async _assessUrlActive(url, timeoutMs = 2500) {
        if (!url || typeof url !== 'string') return false;
        const trimmed = url.trim();
        if (!trimmed) return false;
        if (trimmed.startsWith('blob:') || trimmed.startsWith('data:')) return true;

        const now = Date.now();
        const cached = this._urlHealthCache.get(trimmed);
        if (cached && (now - cached.checkedAt) < 15000) {
            return cached.active;
        }

        if (this._activeAssessments.has(trimmed)) {
            return this._activeAssessments.get(trimmed);
        }

        const promise = (async () => {
            let active = false;
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = setTimeout(() => {
                if (controller) {
                    try { controller.abort(); } catch (e) {}
                }
            }, timeoutMs);

            try {
                if (typeof fetch === 'function') {
                    const response = await fetch(trimmed, {
                        method: 'HEAD',
                        mode: 'no-cors',
                        cache: 'no-store',
                        signal: controller ? controller.signal : undefined
                    });
                    active = Boolean(response);
                }
            } catch (e) {
                active = false;
            } finally {
                clearTimeout(timer);
            }

            // Fallback media probe if fetch probe did not confirm
            if (!active && typeof document !== 'undefined') {
                active = await new Promise((resolve) => {
                    let settled = false;
                    const done = (val) => {
                        if (!settled) {
                            settled = true;
                            clearTimeout(probeTimer);
                            resolve(val);
                        }
                    };
                    const probeTimer = setTimeout(() => done(false), timeoutMs);
                    try {
                        const probeEl = document.createElement('video');
                        probeEl.muted = true;
                        probeEl.playsInline = true;
                        probeEl.preload = 'metadata';
                        probeEl.onloadedmetadata = () => done(true);
                        probeEl.oncanplay = () => done(true);
                        probeEl.onerror = () => done(false);
                        probeEl.src = trimmed;
                    } catch (err) {
                        done(false);
                    }
                });
            }

            this._urlHealthCache.set(trimmed, { active, checkedAt: Date.now() });
            return active;
        })().finally(() => {
            this._activeAssessments.delete(trimmed);
        });

        this._activeAssessments.set(trimmed, promise);
        return promise;
    },

    async _refreshSignedUrl(stream, currentUrl) {
        if (!stream || typeof stream !== 'object') return '';
        const keyPairId = stream.keyPairId || stream.keyId;
        const refreshEndpoint = stream.refreshUrlEndpoint;
        if (!keyPairId || !refreshEndpoint || typeof fetch !== 'function') {
            return '';
        }

        try {
            const response = await fetch(refreshEndpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                cache: 'no-store',
                body: JSON.stringify({
                    keyPairId,
                    expiredUrl: currentUrl || stream.url || '',
                    streamId: stream.id || null
                })
            });
            if (!response.ok) return '';
            const data = await response.json();
            if (data && typeof data.url === 'string' && data.url.trim()) {
                return data.url.trim();
            }
            return '';
        } catch (e) {
            return '';
        }
    },

    _createSmoothFallbackVideoUrl() {
        try {
            if (typeof document === 'undefined') return '';
            const canvas = document.createElement('canvas');
            canvas.width = 1280;
            canvas.height = 720;
            const ctx = canvas.getContext('2d');
            if (!ctx || typeof canvas.captureStream !== 'function') return '';

            let frame = 0;
            const renderFrame = () => {
                frame += 1;
                const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
                grad.addColorStop(0, '#09090b');
                grad.addColorStop(0.5, '#18181b');
                grad.addColorStop(1, '#09090b');
                ctx.fillStyle = grad;
                ctx.fillRect(0, 0, canvas.width, canvas.height);

                const pulse = 0.5 + 0.5 * Math.sin(frame * 0.05);
                ctx.strokeStyle = `rgba(255, 255, 255, ${0.18 + pulse * 0.25})`;
                ctx.lineWidth = 4;
                ctx.beginPath();
                ctx.arc(canvas.width / 2, canvas.height / 2 - 20, 44 + pulse * 6, 0, Math.PI * 2);
                ctx.stroke();

                ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
                ctx.font = '600 24px sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('Stream standby — inactive or expired source', canvas.width / 2, canvas.height / 2 + 56);
            };

            renderFrame();
            const interval = setInterval(renderFrame, 120);
            const streamObj = canvas.captureStream(15);
            const blobUrl = URL.createObjectURL(new Blob([], { type: 'video/mp4' }));
            URL.revokeObjectURL(blobUrl);
            canvas._fallbackInterval = interval;
            canvas._fallbackStream = streamObj;
            return streamObj;
        } catch (e) {
            return '';
        }
    },

    _decodeHtmlEntities(str) {
        if (!str || typeof str !== 'string') return '';
        try {
            if (typeof document !== 'undefined') {
                const textarea = document.createElement('textarea');
                textarea.innerHTML = str;
                return textarea.value;
            }
        } catch (e) {}
        return str
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&#39;|&apos;/gi, "'")
            .replace(/&amp;/gi, '&');
    },

    _tryDecodeBase64Utf8(b64) {
        if (!b64 || typeof b64 !== 'string') return '';
        const cleaned = b64.replace(/\s+/g, '');
        if (!cleaned || cleaned.length < 4 || cleaned.length % 4 === 1) return '';
        if (!/^[A-Za-z0-9+/=_-]+$/.test(cleaned)) return '';
        try {
            const normalized = cleaned.replace(/-/g, '+').replace(/_/g, '/');
            if (typeof atob === 'function') {
                const binary = atob(normalized);
                if (typeof TextDecoder !== 'undefined') {
                    const bytes = new Uint8Array(binary.length);
                    for (let i = 0; i < binary.length; i++) {
                        bytes[i] = binary.charCodeAt(i);
                    }
                    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
                }
                return decodeURIComponent(escape(binary));
            }
        } catch (e) {}
        return '';
    },

    _extractAndResolveInscribedContent(input, stream) {
        const result = {
            resolvedUrl: '',
            directHtml: '',
            blobUrl: ''
        };

        const queue = [];
        const visited = new Set();

        const enqueue = (val) => {
            if (typeof val === 'string') {
                const t = val.trim();
                if (t && !visited.has(t) && visited.size < 25) {
                    visited.add(t);
                    queue.push(t);
                }
            } else if (Array.isArray(val)) {
                const joined = val.filter((x) => typeof x === 'string').join('');
                if (joined.trim()) enqueue(joined.trim());
                for (const item of val) enqueue(item);
            } else if (val && typeof val === 'object') {
                const candidates = [
                    val.url, val.src, val.embed, val.embedHtml, val.html,
                    val.content, val.payload, val.inscribed, val.data, val.uri,
                    val.parts, val.segments, val.chunks
                ];
                for (const c of candidates) {
                    if (c !== undefined && c !== null) {
                        enqueue(c);
                    }
                }
            }
        };

        enqueue(input);
        if (stream && typeof stream === 'object') {
            enqueue(stream.inscribed);
            enqueue(stream.inscribedContent);
            enqueue(stream.embed);
            enqueue(stream.embedHtml);
            enqueue(stream.html);
            enqueue(stream.payload);
            enqueue(stream.parts);
        }

        const isDirectMediaOrEmbedUrl = (candidate) => {
            if (!candidate || typeof candidate !== 'string') return false;
            const s = candidate.trim();
            if (/^(https?:\/\/|\/\/|blob:)/i.test(s)) return true;
            if (/^data:video\//i.test(s)) return true;
            return false;
        };

        while (queue.length > 0) {
            const current = queue.shift();

            // 1. Direct media / embed URL or data:video/* URI
            if (isDirectMediaOrEmbedUrl(current)) {
                result.resolvedUrl = current;
                return result;
            }

            // 2. Data URI unpacking (base64 or URI-encoded)
            if (/^data:([^;,]+)?(;base64)?,(.*)$/is.test(current)) {
                const match = current.match(/^data:([^;,]+)?(;base64)?,(.*)$/is);
                if (match) {
                    const mime = (match[1] || 'text/plain').toLowerCase().trim();
                    const isBase64 = Boolean(match[2]);
                    const rawBody = match[3] || '';

                    if (mime.startsWith('video/')) {
                        result.resolvedUrl = current;
                        return result;
                    }

                    let decodedBody = rawBody;
                    if (isBase64) {
                        const b64Decoded = this._tryDecodeBase64Utf8(rawBody);
                        if (b64Decoded) decodedBody = b64Decoded;
                    } else {
                        try {
                            decodedBody = decodeURIComponent(rawBody);
                        } catch (e) {}
                    }

                    if (mime.includes('html') || /<\s*(iframe|video|source|embed|object)\b/i.test(decodedBody)) {
                        const iframeSrc = decodedBody.match(/<iframe[^>]+src=["']([^"']+)["']/i);
                        const videoSrc = decodedBody.match(/<(?:video|source)[^>]+src=["']([^"']+)["']/i);
                        if (iframeSrc && iframeSrc[1]) {
                            enqueue(iframeSrc[1].trim());
                        } else if (videoSrc && videoSrc[1]) {
                            enqueue(videoSrc[1].trim());
                        } else if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                            try {
                                const htmlBlob = new Blob([decodedBody], { type: 'text/html;charset=utf-8' });
                                const blobUrl = URL.createObjectURL(htmlBlob);
                                result.blobUrl = blobUrl;
                                result.resolvedUrl = blobUrl;
                                return result;
                            } catch (e) {
                                result.directHtml = decodedBody;
                                return result;
                            }
                        } else {
                            result.directHtml = decodedBody;
                            return result;
                        }
                    } else {
                        enqueue(decodedBody);
                    }
                }
            }

            // 3. HTML entities & escaped characters unwrapping
            const unescaped = this._decodeHtmlEntities(current)
                .replace(/\\"/g, '"')
                .replace(/\\'/g, "'")
                .replace(/\\\//g, '/')
                .replace(/\\u([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
            if (unescaped !== current) {
                enqueue(unescaped);
            }

            // 4. URL-encoded string unwrapping
            if (/%[0-9A-Fa-f]{2}/.test(current)) {
                try {
                    const uriDecoded = decodeURIComponent(current);
                    if (uriDecoded !== current) enqueue(uriDecoded);
                } catch (e) {}
            }

            // 5. Raw HTML snippet with <iframe> or <video>/<source>
            if (/<\s*(iframe|video|source|embed)\b/i.test(current)) {
                const srcMatch = current.match(/<(?:iframe|video|source|embed)[^>]*\ssrc=["']([^"']+)["']/i);
                if (srcMatch && srcMatch[1]) {
                    enqueue(srcMatch[1].trim());
                } else if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                    try {
                        const wrappedHtml = current.toLowerCase().includes('<html')
                            ? current
                            : `<!DOCTYPE html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box;margin:0;padding:0}html,body,iframe,video{width:100%;height:100%;border:0;background:#000}</style></head><body>${current}</body></html>`;
                        const htmlBlob = new Blob([wrappedHtml], { type: 'text/html;charset=utf-8' });
                        const blobUrl = URL.createObjectURL(htmlBlob);
                        result.blobUrl = blobUrl;
                        result.resolvedUrl = blobUrl;
                        return result;
                    } catch (e) {
                        result.directHtml = current;
                        return result;
                    }
                } else {
                    result.directHtml = current;
                    return result;
                }
            }

            // 6. JSON-inscribed object or string
            if ((current.startsWith('{') && current.endsWith('}')) || (current.startsWith('"') && current.endsWith('"')) || (current.startsWith('[') && current.endsWith(']'))) {
                try {
                    const parsed = JSON.parse(current);
                    enqueue(parsed);
                } catch (e) {}
            }

            // 7. Embedded URL inside arbitrary inscribed text
            const embeddedUrlMatch = current.match(/(?:https?:\/\/|\/\/)[^\s"'<>`]+/i);
            if (embeddedUrlMatch && embeddedUrlMatch[0]) {
                enqueue(embeddedUrlMatch[0].replace(/[,;)\]]+$/, ''));
            }

            // 8. Base64-inscribed payload inside text or standalone token
            const b64Matches = current.match(/[A-Za-z0-9+/_-]{24,}={0,2}/g);
            if (b64Matches) {
                for (const token of b64Matches) {
                    const decodedB64 = this._tryDecodeBase64Utf8(token);
                    if (decodedB64 && /[\x20-\x7E\n\r\t]/.test(decodedB64)) {
                        enqueue(decodedB64.trim());
                    }
                }
            }
        }

        result.resolvedUrl = input;
        return result;
    },

    _applyResilientPlaybackGuards(container, targetUrl) {
        try {
            if (!container || typeof document === 'undefined') return;
            const mediaEl = container.querySelector('video, iframe');
            if (!mediaEl) return;

            const hideLoader = () => {
                const loader = document.getElementById('playerLoader');
                if (loader) loader.style.display = 'none';
            };

            if (mediaEl.tagName === 'IFRAME') {
                if (!mediaEl.getAttribute('referrerpolicy')) {
                    mediaEl.setAttribute('referrerpolicy', 'no-referrer-when-downgrade');
                }
                let triedFallbackFrameMode = false;
                mediaEl.addEventListener('error', () => {
                    if (triedFallbackFrameMode || !targetUrl) return;
                    triedFallbackFrameMode = true;
                    try {
                        mediaEl.removeAttribute('sandbox');
                        mediaEl.setAttribute('referrerpolicy', 'no-referrer');
                        if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && !targetUrl.startsWith('blob:')) {
                            const bridgeHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><style>*{box-sizing:border-box;margin:0;padding:0}html,body,iframe{width:100%;height:100%;border:0;background:#000}</style></head><body><iframe src="${targetUrl.replace(/"/g, '&quot;')}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="no-referrer"></iframe></body></html>`;
                            const bridgeBlob = new Blob([bridgeHtml], { type: 'text/html;charset=utf-8' });
                            mediaEl.src = URL.createObjectURL(bridgeBlob);
                        }
                    } catch (e) {}
                });
            } else if (mediaEl.tagName === 'VIDEO') {
                mediaEl.muted = true;
                mediaEl.playsInline = true;
                mediaEl.setAttribute('webkit-playsinline', '');
                const attemptPlay = () => {
                    if (typeof mediaEl.play === 'function') {
                        mediaEl.play().then(hideLoader).catch(() => {});
                    }
                };
                attemptPlay();
                const unlockOnce = () => {
                    attemptPlay();
                    document.removeEventListener('pointerdown', unlockOnce, true);
                    document.removeEventListener('keydown', unlockOnce, true);
                };
                document.addEventListener('pointerdown', unlockOnce, true);
                document.addEventListener('keydown', unlockOnce, true);
            }
        } catch (e) {}
    },

    async _resolveDotIsPlayer(targetUrl, stream) {
        try {
            if (!targetUrl || typeof targetUrl !== 'string') return '';
            const normalized = targetUrl.startsWith('//') ? `https:${targetUrl}` : targetUrl.trim();
            if (!/^https?:\/\/[^/]*\.is(?:[/:?#]|$)/i.test(normalized)) return '';
            if (typeof fetch !== 'function') return '';

            const fetchTargets = [normalized];
            if (stream && typeof stream === 'object') {
                const proxyBase = stream.isProxyUrl || stream.proxyEndpoint || stream.proxyUrl;
                if (typeof proxyBase === 'string' && proxyBase.trim()) {
                    const sep = proxyBase.includes('?') ? '&' : '?';
                    fetchTargets.push(`${proxyBase.trim()}${sep}url=${encodeURIComponent(normalized)}`);
                }
            }

            for (const endpoint of fetchTargets) {
                try {
                    const res = await fetch(endpoint, {
                        method: 'GET',
                        cache: 'no-store',
                        referrerPolicy: 'no-referrer'
                    });
                    if (!res || !res.ok) continue;
                    const htmlText = await res.text();
                    if (!htmlText) continue;

                    const streamMatch = htmlText.match(/https?:\/\/[^\s"'<>\\]+\.(?:m3u8|mp4|webm|ogg|mov)(?:\?[^\s"'<>\\]*)?/i);
                    if (streamMatch && streamMatch[0]) {
                        return streamMatch[0];
                    }

                    const playerIframeMatch = htmlText.match(/<iframe[^>]+src=["']([^"']+)["']/i);
                    if (playerIframeMatch && playerIframeMatch[1]) {
                        const rawSrc = playerIframeMatch[1].trim();
                        if (rawSrc.startsWith('//')) return `https:${rawSrc}`;
                        if (rawSrc.startsWith('/')) {
                            const originMatch = normalized.match(/^(https?:\/\/[^/]+)/i);
                            if (originMatch) return `${originMatch[1]}${rawSrc}`;
                        }
                        return rawSrc;
                    }

                    const sourceTagMatch = htmlText.match(/<(?:video|source)[^>]+src=["']([^"']+)["']/i);
                    if (sourceTagMatch && sourceTagMatch[1]) {
                        return sourceTagMatch[1].trim();
                    }
                } catch (e) {}
            }
        } catch (e) {}
        return '';
    },

    async _resolveCrossOriginPlayerOrStream(targetUrl, stream) {
        try {
            if (!targetUrl || typeof targetUrl !== 'string' || typeof fetch !== 'function') {
                return { src: '', html: '' };
            }
            const trimmed = targetUrl.startsWith('//') ? `https:${targetUrl}` : targetUrl.trim();
            if (!/^https?:\/\//i.test(trimmed)) return { src: '', html: '' };

            let isCrossOrigin = true;
            if (typeof window !== 'undefined' && window.location && window.location.origin) {
                try {
                    const parsed = new URL(trimmed);
                    isCrossOrigin = parsed.origin !== window.location.origin;
                } catch (e) {}
            }
            if (!isCrossOrigin) return { src: '', html: '' };

            const relayEndpoints = [];
            if (stream && typeof stream === 'object') {
                const configured = [
                    stream.corsProxyEndpoint,
                    stream.playerHostEndpoint,
                    stream.relayEndpoint,
                    stream.proxyUrl,
                    stream.proxyEndpoint,
                    stream.isProxyUrl
                ];
                for (const ep of configured) {
                    if (typeof ep === 'string' && ep.trim()) {
                        const sep = ep.includes('?') ? '&' : '?';
                        relayEndpoints.push(`${ep.trim()}${sep}url=${encodeURIComponent(trimmed)}`);
                    }
                }
            }

            for (const relayUrl of relayEndpoints) {
                try {
                    const res = await fetch(relayUrl, {
                        method: 'GET',
                        cache: 'no-store',
                        referrerPolicy: 'no-referrer'
                    });
                    if (!res || !res.ok) continue;

                    const contentType = (res.headers && res.headers.get('content-type')) || '';
                    if (contentType.includes('application/json')) {
                        const data = await res.json();
                        if (data && typeof data.streamUrl === 'string' && data.streamUrl.trim()) {
                            return { src: data.streamUrl.trim(), html: '' };
                        }
                        if (data && typeof data.url === 'string' && data.url.trim()) {
                            return { src: data.url.trim(), html: '' };
                        }
                        if (data && typeof data.html === 'string' && data.html.trim()) {
                            return { src: '', html: data.html.trim() };
                        }
                    } else if (contentType.includes('text/html')) {
                        const htmlBody = await res.text();
                        const mediaMatch = htmlBody.match(/https?:\/\/[^\s"'<>\\]+\.(?:m3u8|mp4|webm|ogg|mov)(?:\?[^\s"'<>\\]*)?/i);
                        if (mediaMatch && mediaMatch[0]) {
                            return { src: mediaMatch[0], html: '' };
                        }
                        if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                            const hostedBlob = new Blob([htmlBody], { type: 'text/html;charset=utf-8' });
                            return { src: URL.createObjectURL(hostedBlob), html: '' };
                        }
                        return { src: '', html: htmlBody };
                    } else if (contentType.includes('video/') || contentType.includes('mpegurl')) {
                        return { src: relayUrl, html: '' };
                    }
                } catch (e) {}
            }
        } catch (e) {}
        return { src: '', html: '' };
    },

    init(containerId, stream) {
        const container = document.getElementById(containerId);
        if (!container) return;
        let rawInput = (stream.url || '').trim();

        const inscribedResolution = this._extractAndResolveInscribedContent(rawInput, stream);
        if (inscribedResolution && inscribedResolution.resolvedUrl) {
            rawInput = inscribedResolution.resolvedUrl.trim();
        }

        // Robustly parse and extract src if a full iframe embed code snippet was pasted
        if (rawInput.toLowerCase().includes('<iframe') && rawInput.includes('src=')) {
            const srcMatch = rawInput.match(/src=["']([^"']+)["']/i);
            if (srcMatch && srcMatch[1]) {
                rawInput = srcMatch[1].trim();
            }
        }

        let embedHtml = `
            <div id="playerLoader" style="position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; background: rgba(0,0,0,0.9); z-index: 10; transition: opacity 0.4s ease; transform: translateZ(0);">
                <div style="width: 45px; height: 45px; border: 3px solid rgba(255,255,255,0.15); border-top-color: #fff; border-radius: 50%; animation: playerSpin 0.8s infinite linear;"></div>
            </div>
            <style>@keyframes playerSpin { to { transform: rotate(360deg); } }</style>`;

        const ytMatch = rawInput.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/);
        
        if (ytMatch && ytMatch[1]) {
            embedHtml += `<iframe src="https://www.youtube-nocookie.com/embed/${ytMatch[1]}?autoplay=1&playsinline=1" style="width:100%;height:100%;border:0;border-radius:20px;transform:translateZ(0);will-change:transform;" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen onload="document.getElementById('playerLoader').style.display='none';"></iframe>`;
        } else if (rawInput.match(/\.(mp4|webm|ogg|mov)(\?.*)?$/i) || rawInput.includes('.m3u8') || rawInput.startsWith('data:video/')) {
            // Robust direct video stream & HLS player with full mobile support & hardware acceleration
            embedHtml += `<video src="${rawInput}" controls autoplay playsinline webkit-playsinline muted style="width:100%;height:100%;border-radius:20px;object-fit:contain;touch-action:manipulation;transform:translateZ(0);will-change:transform;" onloadeddata="document.getElementById('playerLoader').style.display='none';"></video>`;
        } else if (inscribedResolution && inscribedResolution.directHtml && !inscribedResolution.blobUrl) {
            const escapedSrcDoc = inscribedResolution.directHtml.replace(/"/g, '&quot;');
            embedHtml += `<iframe srcdoc="${escapedSrcDoc}" style="width:100%;height:100%;border:0;border-radius:20px;transform:translateZ(0);will-change:transform;" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen onload="document.getElementById('playerLoader').style.display='none';"></iframe>`;
        } else {
            embedHtml += `<iframe src="${rawInput}" style="width:100%;height:100%;border:0;border-radius:20px;transform:translateZ(0);will-change:transform;" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen onload="document.getElementById('playerLoader').style.display='none';"></iframe>`;
        }
        
        container.innerHTML = `<div style="position: relative; width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 20px; overflow: hidden; -webkit-overflow-scrolling: touch; transform: translateZ(0);">${embedHtml}</div>`;

        this._applyResilientPlaybackGuards(container, rawInput);

        // Non-blocking real-time URL assessment & smooth fallback for expired/inactive addresses
        const fallbackCandidates = [];
        if (Array.isArray(stream.fallbackUrls)) {
            fallbackCandidates.push(...stream.fallbackUrls);
        }
        if (typeof stream.fallbackUrl === 'string' && stream.fallbackUrl.trim()) {
            fallbackCandidates.push(stream.fallbackUrl.trim());
        }
        if (typeof stream.backupUrl === 'string' && stream.backupUrl.trim()) {
            fallbackCandidates.push(stream.backupUrl.trim());
        }

        const hideLoaderSmoothly = () => {
            const loader = document.getElementById('playerLoader');
            if (loader) {
                loader.style.opacity = '0';
                setTimeout(() => {
                    if (loader) loader.style.display = 'none';
                }, 400);
            }
        };

        let isRecovering = false;

        const switchToSmoothFallback = async () => {
            if (isRecovering) return;
            isRecovering = true;

            try {
                const mediaEl = container.querySelector('video, iframe');
                const activeUrl = (mediaEl && mediaEl.src) ? mediaEl.src : rawInput;

                // Attempt signed URL renewal via backend using keyPairId if configured
                const refreshedUrl = await this._refreshSignedUrl(stream, activeUrl);
                if (refreshedUrl && refreshedUrl !== activeUrl) {
                    const isRefreshedActive = await this._assessUrlActive(refreshedUrl, 2000);
                    if (isRefreshedActive && mediaEl) {
                        mediaEl.src = refreshedUrl;
                        if (mediaEl.tagName === 'VIDEO' && typeof mediaEl.load === 'function') {
                            mediaEl.load();
                            if (typeof mediaEl.play === 'function') {
                                mediaEl.play().catch(() => {});
                            }
                        }
                        hideLoaderSmoothly();
                        return;
                    }
                }

                for (const candidate of fallbackCandidates) {
                    const resolvedCandidate = this._extractAndResolveInscribedContent(candidate, stream).resolvedUrl || candidate;
                    const isCandidateActive = await this._assessUrlActive(resolvedCandidate, 2000);
                    if (isCandidateActive) {
                        if (mediaEl) {
                            mediaEl.src = resolvedCandidate;
                        }
                        hideLoaderSmoothly();
                        return;
                    }
                }

                let videoEl = container.querySelector('video');
                if (!videoEl) {
                    const wrapper = container.firstElementChild;
                    if (wrapper) {
                        const iframeEl = wrapper.querySelector('iframe');
                        if (iframeEl) iframeEl.remove();
                        videoEl = document.createElement('video');
                        videoEl.controls = true;
                        videoEl.autoplay = true;
                        videoEl.playsInline = true;
                        videoEl.setAttribute('webkit-playsinline', '');
                        videoEl.muted = true;
                        videoEl.style.cssText = 'width:100%;height:100%;border-radius:20px;object-fit:contain;touch-action:manipulation;transform:translateZ(0);will-change:transform;';
                        wrapper.appendChild(videoEl);
                    }
                }

                if (videoEl) {
                    const mediaStream = this._createSmoothFallbackVideoUrl();
                    if (mediaStream && 'srcObject' in videoEl) {
                        videoEl.srcObject = mediaStream;
                        videoEl.play().catch(() => {});
                    }
                }
                hideLoaderSmoothly();
            } finally {
                isRecovering = false;
            }
        };

        const mediaEl = container.querySelector('video, iframe');
        if (mediaEl) {
            mediaEl.addEventListener('error', () => {
                switchToSmoothFallback();
            }, { once: true });
        }

        // Real-time background check so active URLs stay instant and expired/inactive URLs recover smoothly
        Promise.resolve().then(async () => {
            const resolvedDotIs = await this._resolveDotIsPlayer(rawInput, stream);
            if (resolvedDotIs && mediaEl && mediaEl.src !== resolvedDotIs) {
                mediaEl.src = resolvedDotIs;
                this._applyResilientPlaybackGuards(container, resolvedDotIs);
            }

            let effectiveUrl = resolvedDotIs || rawInput;
            const crossOriginHost = await this._resolveCrossOriginPlayerOrStream(effectiveUrl, stream);
            if (crossOriginHost && crossOriginHost.src && mediaEl && mediaEl.src !== crossOriginHost.src) {
                mediaEl.src = crossOriginHost.src;
                effectiveUrl = crossOriginHost.src;
                this._applyResilientPlaybackGuards(container, effectiveUrl);
            } else if (crossOriginHost && crossOriginHost.html && mediaEl && mediaEl.tagName === 'IFRAME') {
                mediaEl.removeAttribute('src');
                mediaEl.setAttribute('srcdoc', crossOriginHost.html);
            }

            const isPrimaryActive = await this._assessUrlActive(effectiveUrl, 2500);
            if (!isPrimaryActive) {
                switchToSmoothFallback();
            }
        });
    }
};
