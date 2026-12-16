const InlineVideoPreview = (() => {
    const activeByCard = new WeakMap();

    function isSafeMediaUrl(url) {
        if (!url || typeof url !== 'string') return false;
        const trimmed = url.trim();
        if (!trimmed || /^(javascript|data|vbscript):/i.test(trimmed)) return false;
        try {
            const parsed = new URL(trimmed, window.location.origin);
            return parsed.protocol === 'https:' || parsed.protocol === 'http:';
        } catch {
            return false;
        }
    }

    function getPreviewSource(stream) {
        if (!stream || typeof stream !== 'object') return '';
        const candidates = [
            stream.trailerUrl,
            stream.trailer_url,
            stream.trailer,
            stream.previewUrl,
            stream.url
        ];
        for (const candidate of candidates) {
            if (typeof candidate === 'string' && isSafeMediaUrl(candidate)) {
                return candidate.trim();
            }
        }
        return '';
    }

    function isYouTubeOrIframeUrl(url) {
        return /youtube\.com|youtu\.be|player\.vimeo\.com|<iframe/i.test(url);
    }

    function isHlsStreamUrl(url) {
        if (!url || typeof url !== 'string') return false;
        if (/\.m3u8(\?|#|$)/i.test(url) || url.includes('.m3u8')) return true;
        try {
            const parsed = new URL(url, window.location.origin);
            const pathAndQuery = `${parsed.pathname}${parsed.search}`.toLowerCase();
            return pathAndQuery.includes('.m3u8') || pathAndQuery.includes('m3u8') || pathAndQuery.includes('hls');
        } catch {
            return /m3u8|hls/i.test(url);
        }
    }

    function lockHighestHlsQuality(hlsInstance) {
        if (!hlsInstance || !Array.isArray(hlsInstance.levels) || hlsInstance.levels.length === 0) return;

        let highestLevel = 0;
        let maxScore = -1;

        hlsInstance.levels.forEach((lvl, idx) => {
            const height = typeof lvl.height === 'number' && lvl.height > 0 ? lvl.height : 0;
            const width = typeof lvl.width === 'number' && lvl.width > 0 ? lvl.width : 0;
            const bitrate = typeof lvl.bitrate === 'number' && lvl.bitrate > 0 ? lvl.bitrate : 0;
            const pixels = width * height;
            const score = pixels > 0 ? (pixels * 1000) + bitrate : bitrate;

            if (score > maxScore) {
                maxScore = score;
                highestLevel = idx;
            }
        });

        try {
            hlsInstance.startLevel = highestLevel;
            hlsInstance.loadLevel = highestLevel;
            hlsInstance.nextLevel = highestLevel;
            hlsInstance.currentLevel = highestLevel;
            hlsInstance.autoLevelCapping = highestLevel;
        } catch {}
    }

    function loadHlsLibraryFallback(onReady) {
        if (window.Hls) {
            onReady(window.Hls);
            return;
        }
        const existingScript = document.querySelector('script[data-inline-hls-loader="true"]');
        if (existingScript) {
            existingScript.addEventListener('load', () => onReady(window.Hls || null), { once: true });
            existingScript.addEventListener('error', () => onReady(null), { once: true });
            return;
        }
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';
        script.async = true;
        script.setAttribute('data-inline-hls-loader', 'true');
        script.onload = () => onReady(window.Hls || null);
        script.onerror = () => onReady(null);
        document.head.appendChild(script);
    }

    function stop(card) {
        const entry = activeByCard.get(card);
        if (!entry) return;
        activeByCard.delete(card);

        if (entry.hoverTimer) {
            window.clearTimeout(entry.hoverTimer);
        }

        if (entry.retryTimer) {
            window.clearTimeout(entry.retryTimer);
        }

        if (entry.hls) {
            try {
                entry.hls.destroy();
            } catch {}
        }

        if (entry.mediaEl) {
            try {
                if (entry.mediaEl.tagName === 'VIDEO') {
                    entry.mediaEl.pause();
                    entry.mediaEl.removeAttribute('src');
                    entry.mediaEl.load();
                }
                entry.mediaEl.remove();
            } catch {}
        }

        const thumb = card.querySelector('.mondrian-thumb');
        const img = thumb ? thumb.querySelector('img.lazy-thumb') : null;
        if (img) {
            img.style.opacity = '';
            img.style.visibility = '';
        }
    }

    function start(card, stream) {
        if (!card || !stream) return;
        if (window.matchMedia && window.matchMedia('(max-width: 500px)').matches) return;

        const mediaUrl = getPreviewSource(stream);
        if (!mediaUrl || isYouTubeOrIframeUrl(mediaUrl)) return;

        stop(card);

        const thumb = card.querySelector('.mondrian-thumb');
        if (!thumb) return;

        const state = { hoverTimer: null, retryTimer: null, mediaEl: null, hls: null };
        activeByCard.set(card, state);

        state.hoverTimer = window.setTimeout(() => {
            if (!activeByCard.has(card) || !card.matches(':hover')) {
                stop(card);
                return;
            }

            const video = document.createElement('video');
            video.muted = true;
            video.defaultMuted = true;
            video.loop = true;
            video.autoplay = true;
            video.playsInline = true;
            video.setAttribute('playsinline', '');
            video.setAttribute('webkit-playsinline', '');
            video.preload = 'auto';
            video.className = 'inline-hover-video';
            video.style.cssText = [
                'position:absolute',
                'inset:0',
                'width:100%',
                'height:100%',
                'object-fit:cover',
                'z-index:2',
                'background:#000',
                'pointer-events:none'
            ].join(';');

            state.mediaEl = video;

            const revealVideo = () => {
                const img = thumb.querySelector('img.lazy-thumb');
                if (img) img.style.opacity = '0';
            };

            const attemptPlay = () => {
                if (!activeByCard.has(card) || !card.matches(':hover')) return;
                try {
                    video.muted = true;
                    const p = video.play();
                    if (p && typeof p.catch === 'function') p.catch(() => {});
                } catch {}
            };

            video.addEventListener('loadedmetadata', () => {
                revealVideo();
                attemptPlay();
            });
            video.addEventListener('loadeddata', () => {
                revealVideo();
                attemptPlay();
            });
            video.addEventListener('canplay', revealVideo, { once: true });
            video.addEventListener('playing', revealVideo, { once: true });

            const isHls = isHlsStreamUrl(mediaUrl);

            const attachHlsInstance = (HlsLib, forceAttach = false) => {
                if (!activeByCard.has(card) || !card.matches(':hover')) return;
                if (!HlsLib || !HlsLib.isSupported()) {
                    video.src = mediaUrl;
                    attemptPlay();
                    return;
                }

                if (state.hls) {
                    try { state.hls.destroy(); } catch {}
                    state.hls = null;
                }

                try {
                    video.removeAttribute('src');
                    video.load();
                } catch {}

                const hls = new HlsLib({
                    enableWorker: true,
                    lowLatencyMode: false,
                    startLevel: -1,
                    capLevelToPlayerSize: false,
                    abrEwmaDefaultEstimate: 50000000,
                    abrBandWidthFactor: 1.0,
                    abrBandWidthUpFactor: 1.0,
                    maxBufferLength: 12,
                    maxMaxBufferLength: 24,
                    backBufferLength: 10
                });
                state.hls = hls;

                let networkRecoveries = 0;
                let mediaRecoveries = 0;
                let manifestRetryDone = false;

                hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
                    lockHighestHlsQuality(hls);
                    revealVideo();
                    attemptPlay();
                });

                hls.on(HlsLib.Events.LEVEL_SWITCHING, () => {
                    lockHighestHlsQuality(hls);
                });

                hls.on(HlsLib.Events.LEVEL_SWITCHED, () => {
                    lockHighestHlsQuality(hls);
                });

                hls.on(HlsLib.Events.FRAG_LOADED, () => {
                    lockHighestHlsQuality(hls);
                    if (video.readyState >= 2) {
                        revealVideo();
                        attemptPlay();
                    }
                });

                hls.on(HlsLib.Events.ERROR, (_event, data) => {
                    if (!data || !activeByCard.has(card)) return;
                    if (!data.fatal) return;

                    try {
                        if (data.type === HlsLib.ErrorTypes.NETWORK_ERROR) {
                            if (networkRecoveries < 3) {
                                networkRecoveries += 1;
                                hls.startLoad(-1);
                            } else if (!manifestRetryDone) {
                                manifestRetryDone = true;
                                hls.loadSource(mediaUrl);
                            } else if (forceAttach) {
                                hls.destroy();
                                state.hls = null;
                                video.src = mediaUrl;
                                attemptPlay();
                            }
                        } else if (data.type === HlsLib.ErrorTypes.MEDIA_ERROR) {
                            if (mediaRecoveries < 3) {
                                mediaRecoveries += 1;
                                hls.recoverMediaError();
                                window.setTimeout(attemptPlay, 120);
                            } else {
                                hls.destroy();
                                state.hls = null;
                            }
                        } else {
                            hls.destroy();
                            state.hls = null;
                        }
                    } catch {}
                });

                hls.loadSource(mediaUrl);
                hls.attachMedia(video);
            };

            video.addEventListener('error', () => {
                if (!activeByCard.has(card)) return;
                if (isHls && !state.hls) {
                    loadHlsLibraryFallback((HlsLib) => {
                        if (HlsLib) {
                            attachHlsInstance(HlsLib, false);
                        } else {
                            stop(card);
                        }
                    });
                    return;
                }
                if (isHls && state.hls && !state._hlsFallbackTried) {
                    state._hlsFallbackTried = true;
                    state.retryTimer = window.setTimeout(() => {
                        if (activeByCard.has(card) && card.matches(':hover') && state.hls) {
                            try { state.hls.recoverMediaError(); } catch {}
                            attemptPlay();
                        }
                    }, 350);
                    return;
                }
                stop(card);
            });

            const nativeHlsSupport = video.canPlayType('application/vnd.apple.mpegurl') ||
                video.canPlayType('application/x-mpegURL');

            if (isHls && !nativeHlsSupport) {
                if (window.Hls && window.Hls.isSupported()) {
                    attachHlsInstance(window.Hls, true);
                } else {
                    loadHlsLibraryFallback((HlsLib) => {
                        if (HlsLib && HlsLib.isSupported()) {
                            attachHlsInstance(HlsLib, true);
                        } else {
                            video.src = mediaUrl;
                            attemptPlay();
                        }
                    });
                }
            } else {
                video.src = mediaUrl;
                attemptPlay();
                if (isHls) {
                    state.retryTimer = window.setTimeout(() => {
                        if (activeByCard.has(card) && card.matches(':hover') && video.readyState < 2 && window.Hls) {
                            attachHlsInstance(window.Hls, false);
                        }
                    }, 1800);
                }
            }

            thumb.appendChild(video);
        }, 180);
    }

    function attach(card, stream) {
        if (!card || !stream || card._inlinePreviewBound) return;
        card._inlinePreviewBound = true;

        card.addEventListener('mouseenter', () => start(card, stream));
        card.addEventListener('mouseleave', () => stop(card));
        card.addEventListener('focusin', () => start(card, stream));
        card.addEventListener('focusout', () => stop(card));
    }

    return { attach, start, stop };
})();
