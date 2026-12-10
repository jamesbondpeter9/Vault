const VideoPlayer = {
    _clipboardWatchers: new WeakMap(),

    _extractVideoAddress(text) {
        if (!text) return '';
        let candidate = String(text).trim();

        if (candidate.toLowerCase().includes('<iframe') && candidate.includes('src=')) {
            const srcMatch = candidate.match(/src=["']([^"']+)["']/i);
            if (srcMatch && srcMatch[1]) {
                candidate = srcMatch[1].trim();
            }
        }

        const urlMatch = candidate.match(/https?:\/\/[^\s"'<>]+/i);
        if (urlMatch && urlMatch[0]) {
            candidate = urlMatch[0].trim();
        }

        const isYouTube = /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?|shorts|live)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/.test(candidate);
        const isDirectOrHls = /\.(mp4|webm|ogg|mov|m3u8)(\?.*)?$/i.test(candidate) || candidate.includes('.m3u8');
        const isEmbedOrHttp = /^https?:\/\/.+/i.test(candidate);

        return (isYouTube || isDirectOrHls || isEmbedOrHttp) ? candidate : '';
    },

    _startRealTimeClipboardCheck(containerId, stream, container) {
        const prev = this._clipboardWatchers.get(container);
        if (prev) {
            clearInterval(prev.intervalId);
            window.removeEventListener('focus', prev.onFocus);
            document.removeEventListener('visibilitychange', prev.onVisibilityChange);
        }

        let lastSeenAddress = this._extractVideoAddress(stream && stream.url);

        const checkClipboard = async () => {
            if (!document.hasFocus()) return;
            try {
                if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') return;
                const clipText = await navigator.clipboard.readText();
                const detectedAddress = this._extractVideoAddress(clipText);
                if (detectedAddress && detectedAddress !== lastSeenAddress) {
                    lastSeenAddress = detectedAddress;
                    const updatedStream = Object.assign({}, stream, { url: detectedAddress });
                    this.init(containerId, updatedStream, { _fromClipboardWatch: true });
                }
            } catch (_) {}
        };

        const intervalId = setInterval(checkClipboard, 1200);
        const onFocus = () => checkClipboard();
        const onVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                checkClipboard();
            }
        };

        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onVisibilityChange);
        this._clipboardWatchers.set(container, { intervalId, onFocus, onVisibilityChange });
    },

    _setupRobustPlayback(container, rawInput) {
        const loader = container.querySelector('#playerLoader');
        const hideLoader = () => {
            if (loader) {
                loader.style.opacity = '0';
                setTimeout(() => {
                    if (loader) loader.style.display = 'none';
                }, 400);
            }
        };

        const videoEl = container.querySelector('video');
        if (videoEl) {
            let stallRecoveryTimer = null;
            let retryCount = 0;

            const attemptPlay = () => {
                if (typeof videoEl.play === 'function') {
                    const playPromise = videoEl.play();
                    if (playPromise && typeof playPromise.catch === 'function') {
                        playPromise.catch(() => {
                            videoEl.muted = true;
                            videoEl.play().catch(() => {});
                        });
                    }
                }
            };

            const scheduleStallRecovery = () => {
                if (stallRecoveryTimer) clearTimeout(stallRecoveryTimer);
                stallRecoveryTimer = setTimeout(() => {
                    if (!videoEl.paused && videoEl.readyState < 3) {
                        const currentTime = videoEl.currentTime;
                        videoEl.load();
                        videoEl.currentTime = currentTime;
                        attemptPlay();
                    }
                }, 3500);
            };

            videoEl.addEventListener('canplay', () => {
                hideLoader();
                attemptPlay();
            });
            videoEl.addEventListener('playing', hideLoader);
            videoEl.addEventListener('waiting', scheduleStallRecovery);
            videoEl.addEventListener('stalled', scheduleStallRecovery);
            videoEl.addEventListener('error', () => {
                if (retryCount < 2 && rawInput) {
                    retryCount++;
                    const sep = rawInput.includes('?') ? '&' : '?';
                    videoEl.src = `${rawInput}${sep}_retry=${Date.now()}_${retryCount}`;
                    videoEl.load();
                    attemptPlay();
                } else {
                    hideLoader();
                }
            });

            if (window.Hls && rawInput.includes('.m3u8')) {
                if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
                    videoEl.src = rawInput;
                    attemptPlay();
                } else if (window.Hls.isSupported()) {
                    const hls = new window.Hls({
                        enableWorker: true,
                        lowLatencyMode: true,
                        backBufferLength: 60
                    });
                    hls.loadSource(rawInput);
                    hls.attachMedia(videoEl);
                    hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
                        hideLoader();
                        attemptPlay();
                    });
                    hls.on(window.Hls.Events.ERROR, (_, data) => {
                        if (data && data.fatal) {
                            if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
                                hls.startLoad();
                            } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
                                hls.recoverMediaError();
                            }
                        }
                    });
                }
            } else {
                attemptPlay();
            }
        }

        const iframeEl = container.querySelector('iframe');
        if (iframeEl) {
            const safetyHideTimer = setTimeout(hideLoader, 6000);
            iframeEl.addEventListener('load', () => {
                clearTimeout(safetyHideTimer);
                hideLoader();
            });
        }
    },

    init(containerId, stream, options = {}) {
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

        this._setupRobustPlayback(container, rawInput);
        if (!options._fromClipboardWatch) {
            this._startRealTimeClipboardCheck(containerId, stream, container);
        }
    }
};
