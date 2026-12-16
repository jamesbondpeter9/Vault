(function () {
    if (window.MediaBookHoverEngine) return;

    // Origin & Referrer Security Guard
    try {
        if (window.top !== window.self) {
            window.top.location = window.location.href;
        }
    } catch (e) {}

    const allowedOrigins = [window.location.origin, 'null'];
    if (window.location.origin && !allowedOrigins.includes(window.location.origin)) {
        return;
    }

    const CACHE_KEY = 'video_portal_mediabook_cache_v1';
    const OVERRIDE_KEY = 'video_portal_mediabook_overrides_v1';
    const REFERRER_POLICIES = ['no-referrer', 'origin', 'strict-origin-when-cross-origin', ''];
    const HLS_CDN_URL = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';

    let trailersByKey = new Map();
    let videoStreams = [];
    let blockedTrailerUrls = new Set();
    let activeCard = null;
    let activeVideo = null;
    let activeHls = null;
    let hlsScriptPromise = null;
    let hoverTimer = null;
    let isLoaded = false;
    let loadPromise = null;

    function norm(val) {
        return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
    }

    function normUrl(val) {
        const raw = String(val || '').trim();
        if (!raw) return '';
        try {
            const u = new URL(raw, window.location.origin || 'http://localhost');
            const host = u.hostname.toLowerCase().replace(/^www\./, '');
            const pathname = u.pathname.replace(/\/+$/, '').toLowerCase();
            if (host.includes('youtube.com') || host.includes('youtu.be')) {
                let ytId = '';
                if (u.searchParams.get('v')) ytId = u.searchParams.get('v');
                else if (pathname.includes('/embed/')) ytId = pathname.split('/embed/')[1].split('/')[0];
                else if (host.includes('youtu.be')) ytId = pathname.replace('/', '').split('/')[0];
                if (ytId) return 'yt:' + ytId.toLowerCase();
            }
            if (host.includes('img.youtube.com') || host.includes('i.ytimg.com')) {
                const parts = pathname.split('/vi/');
                if (parts[1]) {
                    const ytId = parts[1].split('/')[0];
                    if (ytId) return 'yt:' + ytId.toLowerCase();
                }
            }
            return `${host}${pathname}${u.search}`.toLowerCase();
        } catch (e) {
            return raw.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
        }
    }

    function isHlsStreamUrl(url) {
        const clean = String(url || '').trim().toLowerCase().split('?')[0].split('#')[0];
        return clean.endsWith('.m3u8') || clean.includes('.m3u8');
    }

    function looksLikeUnsupportedPageUrl(url) {
        const lower = String(url || '').trim().toLowerCase();
        if (!lower) return true;
        if (isHlsStreamUrl(lower)) return false;
        return (
            lower.includes('youtube.com/watch') ||
            lower.includes('youtube.com/shorts') ||
            lower.includes('youtu.be/') ||
            lower.includes('vimeo.com/') ||
            lower.includes('drive.google.com/file/')
        );
    }

    function ensureHlsLibrary() {
        if (window.Hls) return Promise.resolve(window.Hls);
        if (hlsScriptPromise) return hlsScriptPromise;

        hlsScriptPromise = new Promise((resolve) => {
            try {
                const existing = document.querySelector('script[data-mediabook-hls="1"]');
                if (existing) {
                    existing.addEventListener('load', () => resolve(window.Hls || null), { once: true });
                    existing.addEventListener('error', () => resolve(null), { once: true });
                    return;
                }
                const script = document.createElement('script');
                script.src = HLS_CDN_URL;
                script.async = true;
                script.referrerPolicy = 'no-referrer';
                script.dataset.mediabookHls = '1';
                script.onload = () => resolve(window.Hls || null);
                script.onerror = () => resolve(null);
                document.head.appendChild(script);
            } catch (e) {
                resolve(null);
            }
        });

        return hlsScriptPromise;
    }

    function getCandidatesFor(filename) {
        const candidates = [];
        const pathname = window.location.pathname || '';
        const lowerPath = pathname.toLowerCase();
        const mediaIdx = lowerPath.indexOf('/media/');

        if (mediaIdx !== -1) {
            const prefix = pathname.slice(0, mediaIdx + '/Media'.length);
            candidates.push(`${prefix}/${filename}`);
            candidates.push(`${prefix.replace('/Media', '/media')}/${filename}`);
        }

        // Works from both root index.html (Media/...) and Media/*.html (./...)
        candidates.push(`Media/${filename}`);
        candidates.push(`./${filename}`);
        candidates.push(`/Media/${filename}`);

        return Array.from(new Set(candidates));
    }

    function getJsonCandidates() {
        return getCandidatesFor('mediabook.json');
    }

    function getVideosJsonCandidates() {
        return getCandidatesFor('videos.json');
    }

    async function fetchJsonList(urls, arrayKeys) {
        for (const url of urls) {
            try {
                const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store', referrerPolicy: 'no-referrer' });
                if (res && res.ok) {
                    const data = await res.json();
                    if (Array.isArray(data)) return data;
                    if (data && typeof data === 'object') {
                        for (const key of arrayKeys) {
                            if (Array.isArray(data[key])) return data[key];
                        }
                    }
                }
            } catch (e) {}
        }
        return [];
    }

    function findMatchingStream(entry, streams) {
        if (!Array.isArray(streams) || streams.length === 0) return null;
        const eTitle = norm(entry.title);
        const eThumb = normUrl(entry.thumbnail);
        const eStream = normUrl(entry.streamUrl || entry.url);

        for (const s of streams) {
            if (!s || typeof s !== 'object') continue;
            const sTitle = norm(s.title || s.name);
            const sThumb = normUrl(s.thumbnail || s.poster || s.thumb);
            const sUrl = normUrl(s.url || s.streamUrl || s.link);

            if ((eStream && sUrl && eStream === sUrl) ||
                (eThumb && sThumb && eThumb === sThumb) ||
                (eTitle && sTitle && eTitle === sTitle)) {
                return s;
            }
        }
        return null;
    }

    function addKeysToMap(map, keys, entry) {
        keys.forEach((k) => {
            if (k && !map.has(k)) {
                map.set(k, entry);
            }
        });
    }

    function indexEntries(list, streams) {
        const map = new Map();
        if (!Array.isArray(list)) return map;

        const reconciledList = (window.MediaBookDataMatcher && typeof window.MediaBookDataMatcher.reconcileEntriesWithVideos === 'function')
            ? window.MediaBookDataMatcher.reconcileEntriesWithVideos(list, streams || [])
            : list;

        reconciledList.forEach((item) => {
            if (!item || typeof item !== 'object') return;
            if (item.enabled === false) return;
            const trailerUrl = String(item.trailerUrl || item.previewUrl || item.videoUrl || item.url || '').trim();
            if (!trailerUrl) return;

            const matchedStream = findMatchingStream(item, streams || []);
            const title = String(item.title || (matchedStream && (matchedStream.title || matchedStream.name)) || '').trim();
            const streamUrl = String(item.streamUrl || item.pageUrl || (matchedStream && (matchedStream.url || matchedStream.streamUrl)) || '').trim();
            const thumbnail = String(item.thumbnail || item.poster || (matchedStream && (matchedStream.thumbnail || matchedStream.poster || matchedStream.thumb)) || '').trim();

            const entry = {
                id: item.id || (matchedStream && matchedStream.id) || '',
                title,
                streamUrl,
                thumbnail,
                trailerUrl,
                startTime: Math.max(0, Number(item.startTime) || 0)
            };

            const keys = [];
            if (entry.streamUrl) {
                keys.push(`url:${norm(entry.streamUrl)}`);
                if (normUrl(entry.streamUrl)) keys.push(`nurl:${normUrl(entry.streamUrl)}`);
            }
            if (matchedStream && (matchedStream.url || matchedStream.streamUrl)) {
                const mUrl = String(matchedStream.url || matchedStream.streamUrl).trim();
                keys.push(`url:${norm(mUrl)}`);
                if (normUrl(mUrl)) keys.push(`nurl:${normUrl(mUrl)}`);
            }
            if (entry.thumbnail) {
                keys.push(`thumb:${norm(entry.thumbnail)}`);
                if (normUrl(entry.thumbnail)) keys.push(`nthumb:${normUrl(entry.thumbnail)}`);
            }
            if (matchedStream && (matchedStream.thumbnail || matchedStream.poster || matchedStream.thumb)) {
                const mThumb = String(matchedStream.thumbnail || matchedStream.poster || matchedStream.thumb).trim();
                keys.push(`thumb:${norm(mThumb)}`);
                if (normUrl(mThumb)) keys.push(`nthumb:${normUrl(mThumb)}`);
            }
            if (entry.title) {
                keys.push(`title:${norm(entry.title)}`);
            }
            if (matchedStream && (matchedStream.title || matchedStream.name)) {
                keys.push(`title:${norm(matchedStream.title || matchedStream.name)}`);
            }

            addKeysToMap(map, keys, entry);
        });

        return map;
    }

    function loadOverrides() {
        try {
            const raw = localStorage.getItem(OVERRIDE_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : (Array.isArray(parsed.trailers) ? parsed.trailers : []);
        } catch (e) {
            return [];
        }
    }

    async function ensureLoaded(forceReload = false) {
        if (isLoaded && !forceReload) return trailersByKey;
        if (loadPromise && !forceReload) return loadPromise;

        loadPromise = (async () => {
            videoStreams = await fetchJsonList(getVideosJsonCandidates(), ['streams', 'videos', 'items']);
            if ((!videoStreams || videoStreams.length === 0) && typeof StorageDB !== 'undefined' && typeof StorageDB.getStreams === 'function') {
                try {
                    const dbStreams = await StorageDB.getStreams();
                    if (Array.isArray(dbStreams)) videoStreams = dbStreams;
                } catch (e) {}
            }

            let fileEntries = await fetchJsonList(getJsonCandidates(), ['trailers', 'items']);
            if (fileEntries.length > 0) {
                try {
                    localStorage.setItem(CACHE_KEY, JSON.stringify({ trailers: fileEntries }));
                } catch (e) {}
            } else {
                try {
                    const cachedRaw = localStorage.getItem(CACHE_KEY);
                    if (cachedRaw) {
                        const cached = JSON.parse(cachedRaw);
                        fileEntries = Array.isArray(cached) ? cached : (Array.isArray(cached.trailers) ? cached.trailers : []);
                    }
                } catch (e) {}
            }

            const merged = fileEntries.concat(loadOverrides());
            trailersByKey = indexEntries(merged, videoStreams);
            isLoaded = true;
            loadPromise = null;
            return trailersByKey;
        })();

        return loadPromise;
    }

    function findTrailerForCard(card, img) {
        if (card && card.dataset && card.dataset.trailerUrl) {
            return {
                trailerUrl: card.dataset.trailerUrl,
                startTime: Math.max(0, Number(card.dataset.trailerStart) || 0)
            };
        }

        const thumbSrc = (img && (img.currentSrc || img.getAttribute('src') || img.dataset.src)) || '';
        const titleText = (img && img.getAttribute('alt'))
            || (card && card.dataset && card.dataset.title)
            || (card && card.querySelector('.mondrian-overlay') && card.querySelector('.mondrian-overlay').textContent)
            || '';
        const hrefVal = (card && (card.getAttribute('href') || (card.dataset && card.dataset.url))) || '';

        const keys = [
            hrefVal ? `url:${norm(hrefVal)}` : '',
            hrefVal && normUrl(hrefVal) ? `nurl:${normUrl(hrefVal)}` : '',
            thumbSrc ? `thumb:${norm(thumbSrc)}` : '',
            thumbSrc && normUrl(thumbSrc) ? `nthumb:${normUrl(thumbSrc)}` : '',
            titleText ? `title:${norm(titleText)}` : ''
        ].filter(Boolean);

        for (const k of keys) {
            if (trailersByKey.has(k)) {
                return trailersByKey.get(k);
            }
        }
        return null;
    }

    function injectStyles() {
        if (document.getElementById('mediabook-hover-styles')) return;
        const style = document.createElement('style');
        style.id = 'mediabook-hover-styles';
        style.textContent = `
            .mondrian-thumb .mediabook-hover-video {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: cover;
                object-position: center;
                opacity: 0;
                pointer-events: none;
                z-index: 3;
                transition: opacity 0.22s ease;
                background: #000;
            }
            .mondrian-thumb.mediabook-playing .mediabook-hover-video {
                opacity: 1;
            }
            .mondrian-thumb.mediabook-playing > img.lazy-thumb {
                opacity: 0.15;
                transition: opacity 0.22s ease;
            }
        `;
        document.head.appendChild(style);
    }

    function destroyActiveHls() {
        if (activeHls) {
            try {
                activeHls.stopLoad();
                activeHls.detachMedia();
                activeHls.destroy();
            } catch (e) {}
            activeHls = null;
        }
    }

    function stopActivePreview() {
        if (hoverTimer !== null) {
            clearTimeout(hoverTimer);
            hoverTimer = null;
        }
        destroyActiveHls();
        if (activeVideo) {
            try {
                activeVideo.pause();
                activeVideo.removeAttribute('src');
                activeVideo.load();
            } catch (e) {}
            if (activeVideo.parentNode) {
                activeVideo.parentNode.removeChild(activeVideo);
            }
            activeVideo = null;
        }
        if (activeCard) {
            const thumb = activeCard.classList && activeCard.classList.contains('mondrian-thumb')
                ? activeCard
                : activeCard.querySelector('.mondrian-thumb');
            if (thumb) thumb.classList.remove('mediabook-playing');
            activeCard = null;
        }
    }

    async function startPreviewForCard(card) {
        await ensureLoaded(trailersByKey.size === 0);
        if (!card || !card.isConnected) return;

        const thumb = card.classList && card.classList.contains('mondrian-thumb')
            ? card
            : card.querySelector('.mondrian-thumb');
        if (!thumb) return;

        const img = thumb.querySelector('img');
        const trailer = findTrailerForCard(card, img);
        if (!trailer || !trailer.trailerUrl) return;

        if (looksLikeUnsupportedPageUrl(trailer.trailerUrl)) {
            console.warn('MediaBookHoverEngine: HTML5 <video> requires a direct video file (.mp4/.webm/.m3u8), not a watch/share page URL:', trailer.trailerUrl);
            return;
        }

        const normalizedUrl = norm(trailer.trailerUrl);
        if (blockedTrailerUrls.has(normalizedUrl)) return;

        if (activeCard === card && activeVideo) return;
        stopActivePreview();

        const video = document.createElement('video');
        video.className = 'mediabook-hover-video';
        video.referrerPolicy = 'no-referrer';
        video.muted = true;
        video.defaultMuted = true;
        video.loop = true;
        video.playsInline = true;
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');
        video.preload = 'auto';

        if (img && (img.currentSrc || img.src)) {
            video.poster = img.currentSrc || img.src;
        }

        let policyIndex = 0;
        let hasRevealed = false;
        let pendingSeekTarget = null;
        let hasSeekedOnce = false;

        const revealAndPlay = () => {
            if (hasRevealed || activeVideo !== video || !thumb.isConnected) return;
            hasRevealed = true;
            thumb.classList.add('mediabook-playing');
            const playPromise = video.play();
            if (playPromise && typeof playPromise.catch === 'function') {
                playPromise.catch(() => {});
            }
        };

        const handleSourceFailure = () => {
            if (activeVideo !== video) return;
            policyIndex += 1;
            if (policyIndex < REFERRER_POLICIES.length) {
                applyPolicyAndLoad();
            } else {
                blockedTrailerUrls.add(normalizedUrl);
                stopActivePreview();
            }
        };

        const applyPolicyAndLoad = async () => {
            if (activeVideo !== video || !thumb.isConnected) return;
            hasRevealed = false;
            pendingSeekTarget = null;
            hasSeekedOnce = false;
            thumb.classList.remove('mediabook-playing');
            destroyActiveHls();

            const policy = REFERRER_POLICIES[policyIndex];
            if (policy) {
                video.referrerPolicy = policy;
            } else {
                video.removeAttribute('referrerpolicy');
            }

            try {
                video.pause();
                video.removeAttribute('src');
                video.load();

                if (isHlsStreamUrl(trailer.trailerUrl)) {
                    const canPlayNativeHls = Boolean(
                        video.canPlayType('application/vnd.apple.mpegurl') ||
                        video.canPlayType('application/x-mpegURL')
                    );
                    const HlsLib = !canPlayNativeHls ? await ensureHlsLibrary() : null;
                    if (activeVideo !== video || !thumb.isConnected) return;

                    if (HlsLib && HlsLib.isSupported()) {
                        const hls = new HlsLib({
                            enableWorker: true,
                            lowLatencyMode: false,
                            startPosition: trailer.startTime > 0 ? trailer.startTime : -1,
                            xhrSetup: (xhr) => {
                                try {
                                    if (policy === 'origin' && window.location.origin && window.location.origin !== 'null') {
                                        xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
                                    }
                                } catch (e) {}
                            }
                        });
                        activeHls = hls;
                        hls.on(HlsLib.Events.ERROR, (_event, data) => {
                            if (activeVideo !== video) return;
                            if (data && data.fatal) {
                                handleSourceFailure();
                            }
                        });
                        hls.loadSource(trailer.trailerUrl);
                        hls.attachMedia(video);
                        return;
                    }
                }

                video.src = trailer.trailerUrl;
                video.load();
            } catch (e) {
                handleSourceFailure();
            }
        };

        video.addEventListener('loadedmetadata', () => {
            if (activeVideo !== video) return;
            if (!hasSeekedOnce && trailer.startTime > 0 && Number.isFinite(video.duration) && video.duration > 0) {
                const targetTime = Math.min(trailer.startTime, Math.max(0, video.duration - 0.5));
                if (targetTime > 0) {
                    pendingSeekTarget = targetTime;
                    hasSeekedOnce = true;
                    try {
                        video.currentTime = targetTime;
                        return;
                    } catch (e) {
                        pendingSeekTarget = null;
                    }
                }
            }
            if (video.readyState >= 2) {
                revealAndPlay();
            }
        });

        video.addEventListener('seeked', () => {
            if (activeVideo !== video) return;
            pendingSeekTarget = null;
            if (video.readyState >= 2) {
                revealAndPlay();
            }
        });

        video.addEventListener('loadeddata', () => {
            if (activeVideo !== video) return;
            if (pendingSeekTarget === null) {
                revealAndPlay();
            }
        });

        video.addEventListener('canplay', () => {
            if (activeVideo !== video) return;
            if (pendingSeekTarget === null) {
                revealAndPlay();
            }
        });

        video.addEventListener('error', () => {
            handleSourceFailure();
        });

        thumb.appendChild(video);
        activeCard = card;
        activeVideo = video;

        await applyPolicyAndLoad();
    }

    function bindCard(card) {
        if (!card || card.dataset.mediabookBound === '1') return;
        card.dataset.mediabookBound = '1';

        const onEnter = () => {
            if (hoverTimer !== null) {
                clearTimeout(hoverTimer);
            }
            hoverTimer = setTimeout(() => {
                hoverTimer = null;
                startPreviewForCard(card);
            }, 80);
        };

        const onLeave = (e) => {
            if (e && e.relatedTarget && card.contains(e.relatedTarget)) {
                return;
            }
            if (activeCard === card || hoverTimer !== null) {
                stopActivePreview();
            }
        };

        card.addEventListener('pointerenter', onEnter);
        card.addEventListener('mouseenter', onEnter);
        card.addEventListener('pointerleave', onLeave);
        card.addEventListener('mouseleave', onLeave);
        card.addEventListener('pointerdown', onLeave);
    }

    function scanCards() {
        document.querySelectorAll('.mondrian-card, .mondrian-thumb').forEach((el) => {
            const target = el.closest && el.closest('.mondrian-card') ? el.closest('.mondrian-card') : el;
            bindCard(target);
        });
    }

    function observeGrid() {
        const observer = new MutationObserver((mutations) => {
            for (const m of mutations) {
                if (m.addedNodes && m.addedNodes.length > 0) {
                    scanCards();
                    break;
                }
            }
        });

        const startObserving = () => {
            scanCards();
            const rootTarget = document.getElementById('streamsGrid')
                || document.getElementById('tagGrid')
                || document.body;
            if (rootTarget) {
                observer.observe(rootTarget, { childList: true, subtree: true });
            }
        };

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => {
                ensureLoaded().finally(startObserving);
            });
        } else {
            ensureLoaded().finally(startObserving);
        }

        window.addEventListener('pagehide', stopActivePreview, { passive: true });
        window.addEventListener('blur', stopActivePreview, { passive: true });
    }

    injectStyles();
    observeGrid();

    window.MediaBookHoverEngine = {
        reload: async () => {
            isLoaded = false;
            loadPromise = null;
            blockedTrailerUrls.clear();
            await ensureLoaded(true);
            scanCards();
        },
        stop: stopActivePreview
    };
})();
