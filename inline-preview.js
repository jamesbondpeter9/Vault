const InlineVideoPreview = (() => {
    const activeByCard = new WeakMap();
    const fitObserversByCard = new WeakMap();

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

    function applyMildVideoSecurity(videoEl) {
        if (!videoEl) return;
        try {
            videoEl.setAttribute('referrerpolicy', 'no-referrer');
            videoEl.setAttribute('controlsList', 'nodownload');
            videoEl.disablePictureInPicture = true;
            videoEl.disableRemotePlayback = true;
        } catch {}
    }

    function fitVideoToThumbnail(videoEl, thumbEl, cardEl) {
        if (!videoEl || !thumbEl) return;
        try {
            const rect = thumbEl.getBoundingClientRect();
            const boxW = rect.width || thumbEl.clientWidth || 1;
            const boxH = rect.height || thumbEl.clientHeight || 1;
            const boxRatio = boxW / Math.max(1, boxH);

            const imgEl = thumbEl.querySelector('img.lazy-thumb');
            let mediaW = videoEl.videoWidth || 0;
            let mediaH = videoEl.videoHeight || 0;
            if ((!mediaW || !mediaH) && imgEl && imgEl.naturalWidth && imgEl.naturalHeight) {
                mediaW = imgEl.naturalWidth;
                mediaH = imgEl.naturalHeight;
            }

            const isMobile = window.matchMedia && window.matchMedia('(max-width: 500px)').matches;
            videoEl.style.position = 'absolute';
            videoEl.style.inset = '0';
            videoEl.style.width = '100%';
            videoEl.style.height = '100%';
            videoEl.style.zIndex = '2';
            videoEl.style.background = '#000';
            videoEl.style.pointerEvents = 'none';

            if (isMobile) {
                videoEl.style.objectFit = 'cover';
                videoEl.style.objectPosition = 'left center';
                videoEl.style.borderRadius = '6px';
                return;
            }

            videoEl.style.borderRadius = '12px';
            if (mediaW > 0 && mediaH > 0 && boxW > 0 && boxH > 0) {
                const mediaRatio = mediaW / mediaH;
                const ratioDiff = Math.abs(mediaRatio - boxRatio) / Math.max(mediaRatio, boxRatio);
                videoEl.style.objectFit = ratioDiff > 0.45 ? 'fill' : 'cover';
            } else {
                videoEl.style.objectFit = 'cover';
            }

            if (cardEl && cardEl.classList.contains('square')) {
                videoEl.style.objectPosition = 'center';
            } else {
                videoEl.style.objectPosition = 'center';
            }
        } catch {}
    }

    function bindThumbnailAutoFit(card, thumb, videoEl) {
        if (!card || !thumb || !videoEl) return;
        const sync = () => fitVideoToThumbnail(videoEl, thumb, card);
        sync();
        videoEl.addEventListener('loadedmetadata', sync);
        videoEl.addEventListener('loadeddata', sync);
        videoEl.addEventListener('canplay', sync, { once: true });
        videoEl.addEventListener('playing', sync, { once: true });
        videoEl.addEventListener('resize', sync);

        if (typeof ResizeObserver !== 'undefined') {
            let observers = fitObserversByCard.get(card);
            if (!observers) {
                observers = { resize: null, mutation: null };
                fitObserversByCard.set(card, observers);
            }
            if (!observers.resize) {
                const ro = new ResizeObserver(sync);
                ro.observe(thumb);
                observers.resize = ro;
            }
        }
    }

    function unbindThumbnailAutoFit(card) {
        const observers = fitObserversByCard.get(card);
        if (!observers) return;
        if (observers.resize) {
            try { observers.resize.disconnect(); } catch {}
        }
        if (observers.mutation) {
            try { observers.mutation.disconnect(); } catch {}
        }
        fitObserversByCard.delete(card);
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
        unbindThumbnailAutoFit(card);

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
            applyMildVideoSecurity(video);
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
            bindThumbnailAutoFit(card, thumb, video);

            const revealVideo = () => {
                const img = thumb.querySelector('img.lazy-thumb');
                if (img) img.style.opacity = '0';
                fitVideoToThumbnail(video, thumb, card);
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
                    maxBufferLength: 12,
                    maxMaxBufferLength: 24,
                    backBufferLength: 10
                });
                state.hls = hls;

                let networkRecoveries = 0;
                let mediaRecoveries = 0;
                let manifestRetryDone = false;

                hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
                    revealVideo();
                    attemptPlay();
                });

                hls.on(HlsLib.Events.FRAG_LOADED, () => {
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
            fitVideoToThumbnail(video, thumb, card);
        }, 180);
    }

    function attach(card, stream) {
        if (!card || !stream || card._inlinePreviewBound) return;
        card._inlinePreviewBound = true;

        const thumb = card.querySelector('.mondrian-thumb');
        if (thumb && typeof MutationObserver !== 'undefined') {
            let observers = fitObserversByCard.get(card);
            if (!observers) {
                observers = { resize: null, mutation: null };
                fitObserversByCard.set(card, observers);
            }
            if (!observers.mutation) {
                const mo = new MutationObserver((mutations) => {
                    for (const mutation of mutations) {
                        for (const node of mutation.addedNodes) {
                            if (
                                node &&
                                node.nodeType === 1 &&
                                node.tagName === 'VIDEO' &&
                                node.classList.contains('inline-hover-video')
                            ) {
                                bindThumbnailAutoFit(card, thumb, node);
                            }
                        }
                    }
                });
                mo.observe(thumb, { childList: true });
                observers.mutation = mo;
            }
        }

        card.addEventListener('mouseenter', () => start(card, stream));
        card.addEventListener('mouseleave', () => stop(card));
        card.addEventListener('focusin', () => start(card, stream));
        card.addEventListener('focusout', () => stop(card));
    }

    return { attach, start, stop };
})();
