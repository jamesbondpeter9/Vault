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

    init(containerId, stream) {
        const container = document.getElementById(containerId);
        if (!container) return;
        let rawInput = (stream.url || '').trim();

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
        } else if (rawInput.match(/\.(mp4|webm|ogg|mov)(\?.*)?$/i) || rawInput.includes('.m3u8')) {
            // Robust direct video stream & HLS player with full mobile support & hardware acceleration
            embedHtml += `<video src="${rawInput}" controls autoplay playsinline webkit-playsinline muted style="width:100%;height:100%;border-radius:20px;object-fit:contain;touch-action:manipulation;transform:translateZ(0);will-change:transform;" onloadeddata="document.getElementById('playerLoader').style.display='none';"></video>`;
        } else {
            embedHtml += `<iframe src="${rawInput}" style="width:100%;height:100%;border:0;border-radius:20px;transform:translateZ(0);will-change:transform;" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen onload="document.getElementById('playerLoader').style.display='none';"></iframe>`;
        }
        
        container.innerHTML = `<div style="position: relative; width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 20px; overflow: hidden; -webkit-overflow-scrolling: touch; transform: translateZ(0);">${embedHtml}</div>`;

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
                    const isCandidateActive = await this._assessUrlActive(candidate, 2000);
                    if (isCandidateActive) {
                        if (mediaEl) {
                            mediaEl.src = candidate;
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
            const isPrimaryActive = await this._assessUrlActive(rawInput, 2500);
            if (!isPrimaryActive) {
                switchToSmoothFallback();
            }
        });
    }
};
