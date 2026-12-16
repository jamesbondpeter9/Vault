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

    let trailersByKey = new Map();
    let blockedTrailerUrls = new Set();
    let activeCard = null;
    let activeVideo = null;
    let hoverTimer = null;
    let isLoaded = false;
    let loadPromise = null;

    function norm(val) {
        return String(val || '').trim().toLowerCase();
    }

    function getJsonCandidates() {
        const candidates = [];
        const pathname = window.location.pathname || '';
        const lowerPath = pathname.toLowerCase();
        const mediaIdx = lowerPath.indexOf('/media/');

        if (mediaIdx !== -1) {
            const prefix = pathname.slice(0, mediaIdx + '/Media'.length);
            candidates.push(`${prefix}/mediabook.json`);
            candidates.push(`${prefix.replace('/Media', '/media')}/mediabook.json`);
        }

        // Works from both root index.html (Media/mediabook.json) and Media/*.html (./mediabook.json)
        candidates.push('Media/mediabook.json');
        candidates.push('./mediabook.json');
        candidates.push('/Media/mediabook.json');

        return Array.from(new Set(candidates));
    }

    function indexEntries(list) {
        const map = new Map();
        if (!Array.isArray(list)) return map;

        list.forEach((item) => {
            if (!item || typeof item !== 'object') return;
            if (item.enabled === false) return;
            const trailerUrl = String(item.trailerUrl || item.previewUrl || item.videoUrl || item.url || '').trim();
            if (!trailerUrl) return;

            const entry = {
                id: item.id || '',
                title: String(item.title || '').trim(),
                streamUrl: String(item.streamUrl || item.pageUrl || '').trim(),
                thumbnail: String(item.thumbnail || item.poster || '').trim(),
                trailerUrl,
                startTime: Math.max(0, Number(item.startTime) || 0)
            };

            if (entry.streamUrl) map.set(`url:${norm(entry.streamUrl)}`, entry);
            if (entry.thumbnail) map.set(`thumb:${norm(entry.thumbnail)}`, entry);
            if (entry.title) map.set(`title:${norm(entry.title)}`, entry);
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

    async function ensureLoaded() {
        if (isLoaded) return trailersByKey;
        if (loadPromise) return loadPromise;

        loadPromise = (async () => {
            let fileEntries = [];

            for (const url of getJsonCandidates()) {
                try {
                    const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store', referrerPolicy: 'no-referrer' });
                    if (res && res.ok) {
                        const data = await res.json();
                        const list = Array.isArray(data)
                            ? data
                            : (Array.isArray(data.trailers) ? data.trailers : (Array.isArray(data.items) ? data.items : []));
                        fileEntries = list;
                        try {
                            localStorage.setItem(CACHE_KEY, JSON.stringify({ trailers: list }));
                        } catch (e) {}
                        break;
                    }
                } catch (e) {}
            }

            if (fileEntries.length === 0) {
                try {
                    const cachedRaw = localStorage.getItem(CACHE_KEY);
                    if (cachedRaw) {
                        const cached = JSON.parse(cachedRaw);
                        fileEntries = Array.isArray(cached) ? cached : (Array.isArray(cached.trailers) ? cached.trailers : []);
                    }
                } catch (e) {}
            }

            const merged = fileEntries.concat(loadOverrides());
            trailersByKey = indexEntries(merged);
            isLoaded = true;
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

        const thumbSrc = (img && (img.currentSrc || img.getAttribute('src'))) || '';
        const titleText = (img && img.getAttribute('alt'))
            || (card && card.querySelector('.mondrian-overlay') && card.querySelector('.mondrian-overlay').textContent)
            || '';
        const hrefVal = (card && card.getAttribute('href')) || '';

        const keys = [
            hrefVal ? `url:${norm(hrefVal)}` : '',
            thumbSrc ? `thumb:${norm(thumbSrc)}` : '',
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

    function stopActivePreview() {
        if (hoverTimer !== null) {
            clearTimeout(hoverTimer);
            hoverTimer = null;
        }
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
            const thumb = activeCard.querySelector('.mondrian-thumb');
            if (thumb) thumb.classList.remove('mediabook-playing');
            activeCard = null;
        }
    }

    async function startPreviewForCard(card) {
        await ensureLoaded();
        if (!card || !card.isConnected) return;

        const thumb = card.querySelector('.mondrian-thumb');
        if (!thumb) return;

        const img = thumb.querySelector('img');
        const trailer = findTrailerForCard(card, img);
        if (!trailer || !trailer.trailerUrl) return;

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
            const playPromise = video.play();
            if (playPromise && typeof playPromise.then === 'function') {
                playPromise.then(() => {
                    if (activeVideo === video && thumb.isConnected) {
                        thumb.classList.add('mediabook-playing');
                    }
                }).catch(() => {
                    if (activeVideo === video && thumb.isConnected) {
                        thumb.classList.add('mediabook-playing');
                    }
                });
            } else {
                thumb.classList.add('mediabook-playing');
            }
        };

        const applyPolicyAndLoad = () => {
            if (activeVideo !== video || !thumb.isConnected) return;
            hasRevealed = false;
            pendingSeekTarget = null;
            hasSeekedOnce = false;
            thumb.classList.remove('mediabook-playing');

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
                video.src = trailer.trailerUrl;
                video.load();
            } catch (e) {
                if (activeVideo === video) {
                    blockedTrailerUrls.add(normalizedUrl);
                    stopActivePreview();
                }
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

        video.addEventListener('canplaythrough', () => {
            if (activeVideo !== video) return;
            if (pendingSeekTarget === null) {
                revealAndPlay();
            }
        });

        video.addEventListener('canplay', () => {
            if (activeVideo !== video) return;
            if (pendingSeekTarget === null && video.readyState >= 2) {
                revealAndPlay();
            }
        });

        video.addEventListener('error', () => {
            if (activeVideo !== video) return;
            policyIndex += 1;
            if (policyIndex < REFERRER_POLICIES.length) {
                applyPolicyAndLoad();
            } else {
                blockedTrailerUrls.add(normalizedUrl);
                stopActivePreview();
            }
        });

        thumb.appendChild(video);
        activeCard = card;
        activeVideo = video;

        applyPolicyAndLoad();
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
            }, 110);
        };

        const onLeave = () => {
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
        document.querySelectorAll('.mondrian-card').forEach(bindCard);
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
            await ensureLoaded();
            scanCards();
        },
        stop: stopActivePreview
    };
})();
