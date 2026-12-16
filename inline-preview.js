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

const InlineVideoPreviewThumbnailAutomation = (() => {
    const pageConfigs = Object.freeze({
        'movietag.html': Object.freeze({
            pageName: 'movietag.html',
            gridSelector: '#tagGrid',
            cardSelector: '.mondrian-card',
            thumbSelector: '.mondrian-thumb',
            videoSelector: 'video.inline-hover-video',
            thumbImgSelector: 'img.lazy-thumb',
            mobileBreakpoint: '(max-width: 500px)',
            ratioDiffThreshold: 0.45,
            mobileBorderRadius: '6px',
            desktopBorderRadius: '12px',
            mobileObjectPosition: 'left center',
            desktopObjectPosition: 'center'
        }),
        'videotag.html': Object.freeze({
            pageName: 'videotag.html',
            gridSelector: '#tagGrid',
            cardSelector: '.mondrian-card',
            thumbSelector: '.mondrian-thumb',
            videoSelector: 'video.inline-hover-video',
            thumbImgSelector: 'img.lazy-thumb',
            mobileBreakpoint: '(max-width: 500px)',
            ratioDiffThreshold: 0.45,
            mobileBorderRadius: '6px',
            desktopBorderRadius: '12px',
            mobileObjectPosition: 'left center',
            desktopObjectPosition: 'center'
        })
    });

    const cardObservers = new WeakMap();
    const videoFitState = new WeakMap();
    let gridObserver = null;
    let globalListenersBound = false;

    function resolvePageConfig() {
        const pathname = String((window.location && window.location.pathname) || '').toLowerCase();
        const href = String((window.location && window.location.href) || '').toLowerCase();

        if (pathname.endsWith('/media/movietag.html') || pathname.endsWith('/movietag.html') || href.includes('/media/movietag.html')) {
            return pageConfigs['movietag.html'];
        }
        if (pathname.endsWith('/media/videotag.html') || pathname.endsWith('/videotag.html') || href.includes('/media/videotag.html')) {
            return pageConfigs['videotag.html'];
        }

        const titleText = String((document && document.title) || '').toLowerCase();
        if (titleText.includes('studio movies') || titleText.includes('tagged movies')) {
            return pageConfigs['movietag.html'];
        }
        if (titleText.includes('model videos') || titleText.includes('tagged videos')) {
            return pageConfigs['videotag.html'];
        }

        return pageConfigs['movietag.html'];
    }

    function fitVideoInThumbnail(videoEl, thumbEl, cardEl, cfg) {
        if (!videoEl || !thumbEl) return;
        const activeCfg = cfg || resolvePageConfig();

        try {
            const rect = thumbEl.getBoundingClientRect();
            const boxW = rect.width || thumbEl.clientWidth || 1;
            const boxH = rect.height || thumbEl.clientHeight || 1;
            const boxRatio = boxW / Math.max(1, boxH);

            const imgEl = thumbEl.querySelector(activeCfg.thumbImgSelector);
            let mediaW = videoEl.videoWidth || 0;
            let mediaH = videoEl.videoHeight || 0;
            if ((!mediaW || !mediaH) && imgEl && imgEl.naturalWidth && imgEl.naturalHeight) {
                mediaW = imgEl.naturalWidth;
                mediaH = imgEl.naturalHeight;
            }

            const isMobile = Boolean(window.matchMedia && window.matchMedia(activeCfg.mobileBreakpoint).matches);

            videoEl.style.position = 'absolute';
            videoEl.style.inset = '0';
            videoEl.style.width = '100%';
            videoEl.style.height = '100%';
            videoEl.style.zIndex = '2';
            videoEl.style.background = '#000';
            videoEl.style.pointerEvents = 'none';

            if (isMobile) {
                videoEl.style.objectFit = 'cover';
                videoEl.style.objectPosition = activeCfg.mobileObjectPosition;
                videoEl.style.borderRadius = activeCfg.mobileBorderRadius;
                return;
            }

            videoEl.style.borderRadius = activeCfg.desktopBorderRadius;

            if (mediaW > 0 && mediaH > 0 && boxW > 0 && boxH > 0) {
                const mediaRatio = mediaW / mediaH;
                const ratioDiff = Math.abs(mediaRatio - boxRatio) / Math.max(mediaRatio, boxRatio);
                videoEl.style.objectFit = ratioDiff > activeCfg.ratioDiffThreshold ? 'fill' : 'cover';
            } else {
                videoEl.style.objectFit = 'cover';
            }

            if (cardEl && cardEl.classList.contains('square')) {
                videoEl.style.objectPosition = activeCfg.desktopObjectPosition;
            } else {
                videoEl.style.objectPosition = activeCfg.desktopObjectPosition;
            }
        } catch {}
    }

    function bindVideoEvents(videoEl, thumbEl, cardEl, cfg) {
        if (!videoEl || videoFitState.has(videoEl)) return;

        const sync = () => fitVideoInThumbnail(videoEl, thumbEl, cardEl, cfg);
        const onLoadedMetadata = () => sync();
        const onLoadedData = () => sync();
        const onCanPlay = () => sync();
        const onPlaying = () => sync();
        const onResize = () => sync();

        videoEl.addEventListener('loadedmetadata', onLoadedMetadata);
        videoEl.addEventListener('loadeddata', onLoadedData);
        videoEl.addEventListener('canplay', onCanPlay, { once: true });
        videoEl.addEventListener('playing', onPlaying, { once: true });
        videoEl.addEventListener('resize', onResize);

        videoFitState.set(videoEl, {
            sync,
            cleanup: () => {
                videoEl.removeEventListener('loadedmetadata', onLoadedMetadata);
                videoEl.removeEventListener('loadeddata', onLoadedData);
                videoEl.removeEventListener('canplay', onCanPlay);
                videoEl.removeEventListener('playing', onPlaying);
                videoEl.removeEventListener('resize', onResize);
            }
        });

        sync();
        window.requestAnimationFrame(sync);
    }

    function cleanupCardObservers(cardEl) {
        const existing = cardObservers.get(cardEl);
        if (!existing) return;
        if (existing.resizeObserver) {
            try { existing.resizeObserver.disconnect(); } catch {}
        }
        if (existing.thumbObserver) {
            try { existing.thumbObserver.disconnect(); } catch {}
        }
        if (existing.cleanupCardListeners) {
            try { existing.cleanupCardListeners(); } catch {}
        }
        cardObservers.delete(cardEl);
    }

    function bindCardAutomation(cardEl, cfg) {
        if (!cardEl) return;
        const activeCfg = cfg || resolvePageConfig();
        const thumbEl = cardEl.querySelector(activeCfg.thumbSelector);
        if (!thumbEl) return;

        cleanupCardObservers(cardEl);

        const syncActiveVideos = () => {
            const videos = thumbEl.querySelectorAll(activeCfg.videoSelector);
            videos.forEach((vid) => {
                bindVideoEvents(vid, thumbEl, cardEl, activeCfg);
                fitVideoInThumbnail(vid, thumbEl, cardEl, activeCfg);
            });
        };

        let resizeObserver = null;
        if (typeof ResizeObserver !== 'undefined') {
            resizeObserver = new ResizeObserver(() => {
                syncActiveVideos();
            });
            resizeObserver.observe(thumbEl);
        }

        let thumbObserver = null;
        if (typeof MutationObserver !== 'undefined') {
            thumbObserver = new MutationObserver((mutations) => {
                for (const mutation of mutations) {
                    for (const added of mutation.addedNodes) {
                        if (
                            added &&
                            added.nodeType === 1 &&
                            added.tagName === 'VIDEO' &&
                            added.matches(activeCfg.videoSelector)
                        ) {
                            bindVideoEvents(added, thumbEl, cardEl, activeCfg);
                            fitVideoInThumbnail(added, thumbEl, cardEl, activeCfg);
                        }
                    }
                    for (const removed of mutation.removedNodes) {
                        if (removed && videoFitState.has(removed)) {
                            const state = videoFitState.get(removed);
                            if (state && typeof state.cleanup === 'function') state.cleanup();
                            videoFitState.delete(removed);
                        }
                    }
                }
            });
            thumbObserver.observe(thumbEl, { childList: true });
        }

        const timers = [];
        const scheduleDelayedSync = () => {
            syncActiveVideos();
            timers.push(window.setTimeout(syncActiveVideos, 180));
            timers.push(window.setTimeout(syncActiveVideos, 320));
            timers.push(window.setTimeout(syncActiveVideos, 700));
        };

        const onMouseEnter = () => scheduleDelayedSync();
        const onFocusIn = () => scheduleDelayedSync();

        cardEl.addEventListener('mouseenter', onMouseEnter);
        cardEl.addEventListener('focusin', onFocusIn);

        cardObservers.set(cardEl, {
            resizeObserver,
            thumbObserver,
            cleanupCardListeners: () => {
                while (timers.length > 0) {
                    const t = timers.pop();
                    window.clearTimeout(t);
                }
                cardEl.removeEventListener('mouseenter', onMouseEnter);
                cardEl.removeEventListener('focusin', onFocusIn);
            }
        });

        syncActiveVideos();
    }

    function adjustAll(cfg) {
        const activeCfg = cfg || resolvePageConfig();
        const gridEl = document.querySelector(activeCfg.gridSelector);
        const scope = gridEl || document;
        const cards = scope.querySelectorAll(activeCfg.cardSelector);
        cards.forEach((cardEl) => {
            bindCardAutomation(cardEl, activeCfg);
            const thumbEl = cardEl.querySelector(activeCfg.thumbSelector);
            if (!thumbEl) return;
            thumbEl.querySelectorAll(activeCfg.videoSelector).forEach((vid) => {
                fitVideoInThumbnail(vid, thumbEl, cardEl, activeCfg);
            });
        });
    }

    function init(overridePageName) {
        const cfg = overridePageName && pageConfigs[overridePageName]
            ? pageConfigs[overridePageName]
            : resolvePageConfig();

        adjustAll(cfg);

        const gridEl = document.querySelector(cfg.gridSelector);
        if (gridEl && typeof MutationObserver !== 'undefined') {
            if (gridObserver) {
                try { gridObserver.disconnect(); } catch {}
            }
            gridObserver = new MutationObserver((mutations) => {
                let shouldSync = false;
                for (const mutation of mutations) {
                    for (const added of mutation.addedNodes) {
                        if (added && added.nodeType === 1) {
                            if (added.matches && added.matches(cfg.cardSelector)) {
                                bindCardAutomation(added, cfg);
                                shouldSync = true;
                            } else if (added.querySelectorAll) {
                                added.querySelectorAll(cfg.cardSelector).forEach((nestedCard) => {
                                    bindCardAutomation(nestedCard, cfg);
                                });
                                shouldSync = true;
                            }
                        }
                    }
                    for (const removed of mutation.removedNodes) {
                        if (removed && removed.nodeType === 1) {
                            if (removed.matches && removed.matches(cfg.cardSelector)) {
                                cleanupCardObservers(removed);
                            } else if (removed.querySelectorAll) {
                                removed.querySelectorAll(cfg.cardSelector).forEach((nestedCard) => {
                                    cleanupCardObservers(nestedCard);
                                });
                            }
                        }
                    }
                }
                if (shouldSync) {
                    adjustAll(cfg);
                }
            });
            gridObserver.observe(gridEl, { childList: true, subtree: true });
        }

        if (!globalListenersBound) {
            globalListenersBound = true;
            window.addEventListener('resize', () => adjustAll(resolvePageConfig()), { passive: true });
            window.addEventListener('orientationchange', () => {
                window.setTimeout(() => adjustAll(resolvePageConfig()), 180);
            }, { passive: true });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => init(), { once: true });
    } else {
        init();
    }

    return {
        init,
        adjustAll,
        bindCardAutomation,
        fitVideoInThumbnail,
        resolvePageConfig,
        configs: pageConfigs
    };
})();
