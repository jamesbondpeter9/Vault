const VideoPlayer = {
    _streams: new Map(),
    _lastInitByContainer: new Map(),
    _activeByUrl: new Map(),
    _mobileInitCache: new Map(),
    _segmentCache: new Map(),
    _originState: new Map(),
    _activeControllers: new Set(),
    _allowedOrigins: null, // Optional Set or Array of allowed hostnames; null allows same-origin + configured streams
    _segmentTtlMs: 45000,
    _preSegmentWarmCount: 3,

    _abortActiveRequests() {
        this._activeControllers.forEach((ctrl) => {
            try { ctrl.abort(); } catch {}
        });
        this._activeControllers.clear();
    },

    _canRequestOwnerUrl(url, { allowCrossOriginPrefetch = false } = {}) {
        if (!this._isSafeUrl(url)) return false;
        try {
            const parsed = new URL(url, window.location.origin);
            const isSameOrigin = parsed.origin === window.location.origin;
            if (Array.isArray(this._allowedOrigins) || this._allowedOrigins instanceof Set) {
                const list = this._allowedOrigins instanceof Set ? this._allowedOrigins : new Set(this._allowedOrigins);
                if (!isSameOrigin && !list.has(parsed.hostname)) return false;
            }
            if (!isSameOrigin && !allowCrossOriginPrefetch) return false;
            return true;
        } catch {
            return false;
        }
    },

    async _acquireOriginSlot(url, minGapMs = 350, maxConcurrent = 2) {
        let origin = 'local';
        try { origin = new URL(url, window.location.origin).origin; } catch {}

        const state = this._originState.get(origin) || { active: 0, lastAt: 0, queue: [] };
        this._originState.set(origin, state);

        if (state.active >= maxConcurrent) {
            await new Promise((resolve) => state.queue.push(resolve));
        }

        const waitMs = Math.max(0, state.lastAt + minGapMs - Date.now());
        if (waitMs > 0) {
            await new Promise((resolve) => window.setTimeout(resolve, waitMs));
        }

        state.active += 1;
        state.lastAt = Date.now();

        return () => {
            state.active = Math.max(0, state.active - 1);
            const next = state.queue.shift();
            if (next) next();
        };
    },

    _getCachedSegment(url) {
        const entry = this._segmentCache && this._segmentCache.get(url);
        if (!entry) return null;
        if (Date.now() - entry.cachedAt > this._segmentTtlMs) {
            if (entry.objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                try { URL.revokeObjectURL(entry.objectUrl); } catch {}
            }
            this._segmentCache.delete(url);
            return null;
        }
        return entry;
    },

    _preloadLeadingSegments(player, hlsInst, rawInput, count = 3) {
        if (!player || !hlsInst || !rawInput || !rawInput.includes('.m3u8')) return;
        if (document.hidden || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
        if (!player._canRequestOwnerUrl(rawInput, { allowCrossOriginPrefetch: false })) return;

        const levels = Array.isArray(hlsInst.levels) ? hlsInst.levels : [];
        if (levels.length === 0) return;

        const levelIndex = (typeof hlsInst.currentLevel === 'number' && hlsInst.currentLevel >= 0)
            ? hlsInst.currentLevel
            : (typeof hlsInst.nextLevel === 'number' && hlsInst.nextLevel >= 0)
                ? hlsInst.nextLevel
                : 0;

        const details = levels[levelIndex] && levels[levelIndex].details;
        const fragments = details && Array.isArray(details.fragments) ? details.fragments : null;
        if (!fragments || fragments.length === 0) return;

        if (!hlsInst._preSegInFlight) {
            hlsInst._preSegInFlight = new Set();
        }

        const maxCount = Math.max(1, Math.min(count, fragments.length));
        let queued = 0;

        for (let i = 0; i < fragments.length && queued < maxCount; i += 1) {
            const frag = fragments[i];
            const rawSegUrl = frag && (frag.url || frag.relurl);
            if (!rawSegUrl) continue;

            let resolvedSegUrl = rawSegUrl;
            try { resolvedSegUrl = new URL(rawSegUrl, rawInput).href; } catch {}

            if (!player.MobileSection._isSafeUrl(resolvedSegUrl)) continue;
            if (player._getCachedSegment(resolvedSegUrl) || hlsInst._preSegInFlight.has(resolvedSegUrl)) continue;

            hlsInst._preSegInFlight.add(resolvedSegUrl);
            queued += 1;

            player._xhrOrFetchLoad(
                { url: resolvedSegUrl, responseType: 'arraybuffer' },
                { loadTimeout: 10000 },
                {
                    onSuccess: (res) => {
                        if (res && res.data) {
                            player.MobileSection._storeSegmentInCache(player, resolvedSegUrl, res.data, 'application/octet-stream');
                        }
                        hlsInst._preSegInFlight.delete(resolvedSegUrl);
                    },
                    onError: () => hlsInst._preSegInFlight.delete(resolvedSegUrl),
                    onTimeout: () => hlsInst._preSegInFlight.delete(resolvedSegUrl)
                }
            );
        }
    },

    _bindPreSegmentWarmup(player, videoEl, rawInput, count = 3) {
        if (!player || !videoEl || !rawInput || !rawInput.includes('.m3u8')) return;
        const hlsInst = videoEl._hlsInstance || videoEl._mobileHlsInstance;
        const HlsClass = window.Hls;
        if (!hlsInst || !HlsClass || !HlsClass.Events || hlsInst._preSegBound) return;
        hlsInst._preSegBound = true;

        const trigger = () => {
            this._preloadLeadingSegments(player, hlsInst, rawInput, count);
        };

        hlsInst.on(HlsClass.Events.MANIFEST_PARSED, trigger);
        if (HlsClass.Events.LEVEL_LOADED) {
            hlsInst.on(HlsClass.Events.LEVEL_LOADED, trigger);
        }
    },

    _xhrOrFetchLoad(context, config, callbacks) {
        const url = context && context.url;
        if (!this._canRequestOwnerUrl(url, { allowCrossOriginPrefetch: true })) {
            callbacks.onError && callbacks.onError({ code: 403, text: 'Blocked by owner-protection policy' }, context);
            return;
        }

        const useXhr = Boolean(context && context.responseType === 'arraybuffer' && typeof XMLHttpRequest !== 'undefined');
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        if (controller) this._activeControllers.add(controller);

        let released = false;
        const releaseSlotHolder = { release: () => {} };
        const releaseOnce = () => {
            if (released) return;
            released = true;
            releaseSlotHolder.release();
            if (controller) this._activeControllers.delete(controller);
        };

        this._acquireOriginSlot(url, 350, 2).then((release) => {
            releaseSlotHolder.release = release;
            if (document.hidden) {
                releaseOnce();
                callbacks.onTimeout && callbacks.onTimeout({ code: 0, text: 'Paused while hidden' }, context);
                return;
            }

            const stats = context.stats || (context.stats = {});
            stats.loading = { start: performance.now(), first: 0, end: 0 };

            if (useXhr) {
                const xhr = new XMLHttpRequest();
                xhr.open('GET', url, true);
                xhr.responseType = 'arraybuffer';
                xhr.referrerPolicy = 'no-referrer';
                xhr.timeout = (config && config.loadTimeout) || 12000;
                if (context.rangeEnd) {
                    xhr.setRequestHeader('Range', `bytes=${context.rangeStart || 0}-${context.rangeEnd - 1}`);
                }
                xhr.onreadystatechange = () => {
                    if (xhr.readyState === 2 && !stats.loading.first) stats.loading.first = performance.now();
                };
                xhr.onload = () => {
                    stats.loading.end = performance.now();
                    releaseOnce();
                    if (xhr.status >= 200 && xhr.status < 300) {
                        callbacks.onSuccess({ url: xhr.responseURL || url, data: xhr.response }, stats, context, xhr);
                    } else {
                        callbacks.onError({ code: xhr.status, text: xhr.statusText }, context, xhr);
                    }
                };
                xhr.onerror = xhr.ontimeout = () => {
                    stats.loading.end = performance.now();
                    releaseOnce();
                    callbacks.onError({ code: xhr.status || 0, text: 'XHR stream load failed' }, context, xhr);
                };
                xhr.send();
                return;
            }

            const headers = {};
            if (context.rangeEnd) {
                headers.Range = `bytes=${context.rangeStart || 0}-${context.rangeEnd - 1}`;
            }

            fetch(url, {
                method: 'GET',
                headers,
                mode: 'cors',
                credentials: 'omit',
                referrerPolicy: 'no-referrer',
                signal: controller ? controller.signal : undefined
            }).then(async (res) => {
                if (!stats.loading.first) stats.loading.first = performance.now();
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = context.responseType === 'arraybuffer' ? await res.arrayBuffer() : await res.text();
                stats.loading.end = performance.now();
                releaseOnce();
                callbacks.onSuccess({ url: res.url || url, data }, stats, context, res);
            }).catch((err) => {
                stats.loading.end = performance.now();
                releaseOnce();
                callbacks.onError({ code: 0, text: err && err.message ? err.message : 'Fetch stream load failed' }, context, err);
            });
        });
    },

    _createOwnerSafeHlsConfig(baseConfig = {}) {
        const self = this;
        class PoliteLoader {
            constructor(config) {
                this.config = config || {};
                this.context = null;
                this.callbacks = null;
                this.aborted = false;
            }
            destroy() { this.aborted = true; }
            abort() { this.aborted = true; }
            load(context, config, callbacks) {
                this.context = context;
                this.callbacks = callbacks;
                self._xhrOrFetchLoad(context, config || this.config, {
                    onSuccess: (response, stats, ctx, net) => {
                        if (!this.aborted) callbacks.onSuccess(response, stats, ctx, net);
                    },
                    onError: (error, ctx, net) => {
                        if (!this.aborted) callbacks.onError(error, ctx, net);
                    },
                    onTimeout: (stats, ctx) => {
                        if (!this.aborted && callbacks.onTimeout) callbacks.onTimeout(stats, ctx);
                    }
                });
            }
        }

        return {
            ...baseConfig,
            xhrSetup(xhr) {
                try { xhr.withCredentials = false; } catch {}
            },
            fLoader: PoliteLoader,
            pLoader: PoliteLoader
        };
    },

    _tuneHlsForSmoothSegments(baseConfig = {}) {
        const tuned = this._createOwnerSafeHlsConfig({
            enableWorker: true,
            lowLatencyMode: false,
            startLevel: -1,
            abrEwmaDefaultEstimate: 1200000,
            abrBandWidthFactor: 0.85,
            abrBandWidthUpFactor: 0.7,
            fragLoadingTimeOut: 10000,
            fragLoadingMaxRetry: 3,
            fragLoadingRetryDelay: 400,
            manifestLoadingTimeOut: 8000,
            manifestLoadingMaxRetry: 2,
            capLevelToPlayerSize: true,
            ...baseConfig
        });

        const BaseLoader = tuned.fLoader;
        const self = this;
        class CachedPoliteLoader extends BaseLoader {
            load(context, config, callbacks) {
                const url = context && context.url;
                const cached = url ? self._getCachedSegment(url) : null;
                if (cached && cached.data && !context.rangeEnd) {
                    const stats = context.stats || (context.stats = {});
                    const now = performance.now();
                    stats.loading = { start: now, first: now, end: now };
                    callbacks.onSuccess({ url, data: cached.data }, stats, context, { fromCache: true });
                    return;
                }
                super.load(context, config, callbacks);
            }
        }

        tuned.fLoader = CachedPoliteLoader;
        return tuned;
    },

    _recoverBufferingGap(videoEl, loaderId) {
        if (!videoEl || document.hidden) return;
        const hlsInst = videoEl._hlsInstance || videoEl._mobileHlsInstance;
        const nowSec = typeof videoEl.currentTime === 'number' && !Number.isNaN(videoEl.currentTime)
            ? videoEl.currentTime
            : 0;

        try {
            if (hlsInst && typeof hlsInst.startLoad === 'function') {
                hlsInst.startLoad(nowSec);
            }
            if (videoEl.buffered && videoEl.buffered.length > 0) {
                for (let i = 0; i < videoEl.buffered.length - 1; i += 1) {
                    const gapStart = videoEl.buffered.end(i);
                    const nextStart = videoEl.buffered.start(i + 1);
                    if (nowSec >= gapStart - 0.15 && nowSec < nextStart && nextStart - gapStart < 1.5) {
                        videoEl.currentTime = nextStart + 0.05;
                        break;
                    }
                }
            }
        } catch {}

        if (videoEl.readyState >= 2 && loaderId) {
            this.MobileSection._hideLoaderEl(loaderId);
        }
    },

    destroy(containerId) {
        this._abortActiveRequests();
        const videoEl = containerId ? document.getElementById(`playerVideo_${containerId}`) : null;
        if (videoEl && (videoEl._hlsInstance || videoEl._mobileHlsInstance)) {
            try { (videoEl._hlsInstance || videoEl._mobileHlsInstance).destroy(); } catch {}
        }
        if (containerId) {
            this._lastInitByContainer.delete(containerId);
        }
    },

    MobileSection: {
        _isSafeUrl(url) {
            if (!url || typeof url !== 'string') return false;
            const trimmed = url.trim();
            if (/^(javascript|data|vbscript):/i.test(trimmed)) return false;
            try {
                const parsed = new URL(trimmed, window.location.origin);
                return parsed.protocol === 'https:' || parsed.protocol === 'http:';
            } catch {
                return false;
            }
        },

        _extractIframeSrc(rawInput) {
            if (rawInput.toLowerCase().includes('<iframe') && rawInput.includes('src=')) {
                const m = rawInput.match(/src=["']([^"']+)["']/i);
                if (m && m[1]) return m[1].trim();
            }
            return rawInput;
        },

        _resolveUrl(player, stream) {
            if (!stream) return '';

            const candidates = [];
            if (Array.isArray(stream.urls) && stream.urls.length > 0) {
                for (const entry of stream.urls) {
                    if (typeof entry === 'string') {
                        candidates.push(entry);
                    } else if (entry && typeof entry === 'object') {
                        if (stream.streamKey && (entry.id === stream.streamKey || entry.key === stream.streamKey)) {
                            candidates.unshift(entry.url || '');
                        } else if (entry.url) {
                            candidates.push(entry.url);
                        }
                    }
                }
            }

            if (stream.url) {
                candidates.unshift(stream.url);
            }

            const pickedIndex = typeof stream.urlIndex === 'number' && stream.urlIndex >= 0 && stream.urlIndex < candidates.length
                ? stream.urlIndex
                : 0;

            const ordered = [
                candidates[pickedIndex],
                ...candidates.filter((_, idx) => idx !== pickedIndex)
            ].filter(Boolean);

            const token = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
            const safeList = ordered.filter((u) => this._isSafeUrl(this._extractIframeSrc(String(u).trim())));

            player._streams.set(token, safeList);
            return safeList[0] || '';
        },

        _hideLoaderEl(loaderId) {
            const loader = document.getElementById(loaderId);
            if (loader) {
                loader.style.display = 'none';
                loader.style.opacity = '0';
            }
        },

        _showLoaderEl(loaderId) {
            if (document.hidden) return;
            const loader = document.getElementById(loaderId);
            if (loader) {
                loader.style.display = 'flex';
                loader.style.opacity = '1';
            }
        },

        _bindLoaderLifecycle(container, videoEl, loaderId) {
            if (!container || !loaderId) return;

            const hide = () => this._hideLoaderEl(loaderId);
            const showOnBuffering = () => {
                if (document.hidden) return;
                if (videoEl && videoEl.readyState >= 3 && !videoEl.seeking) return;
                this._showLoaderEl(loaderId);
            };

            const iframes = container.querySelectorAll('iframe');
            iframes.forEach((frame) => {
                if (frame._loaderBound) return;
                frame._loaderBound = true;
                frame.addEventListener('load', hide, { once: true });
                frame.addEventListener('error', hide, { once: true });
            });

            if (videoEl && !videoEl._loaderLifecycleBound) {
                videoEl._loaderLifecycleBound = true;
                videoEl.addEventListener('loadedmetadata', () => {
                    if (videoEl.readyState >= 2) hide();
                });
                videoEl.addEventListener('loadeddata', hide);
                videoEl.addEventListener('canplay', hide);
                videoEl.addEventListener('canplaythrough', hide);
                videoEl.addEventListener('playing', hide);
                videoEl.addEventListener('timeupdate', () => {
                    if (videoEl.currentTime > 0 || videoEl.readyState >= 2) {
                        hide();
                    }
                });
                videoEl.addEventListener('waiting', () => {
                    showOnBuffering();
                    VideoPlayer._recoverBufferingGap(videoEl, loaderId);
                });
                videoEl.addEventListener('seeking', () => {
                    if (!document.hidden && videoEl.readyState < 2) {
                        this._showLoaderEl(loaderId);
                    }
                });
                videoEl.addEventListener('seeked', () => {
                    if (videoEl.readyState >= 2) hide();
                });
                videoEl.addEventListener('error', hide);
            }

            if (container._loaderWatchdogTimer) {
                window.clearTimeout(container._loaderWatchdogTimer);
            }
            container._loaderWatchdogTimer = window.setTimeout(() => {
                if (!container.isConnected) return;
                hide();
            }, 3500);
        },

        _smoothSegmentBoundaryTransition(player, videoEl, rawInput, loaderId) {
            if (!videoEl || videoEl._segmentBoundaryTransitionBound) return;
            videoEl._segmentBoundaryTransitionBound = true;

            const hasBufferedAheadOf = (timeSec, minLead = 0.05) => {
                try {
                    if (!videoEl.buffered || videoEl.buffered.length === 0) return false;
                    for (let i = 0; i < videoEl.buffered.length; i += 1) {
                        const start = videoEl.buffered.start(i);
                        const end = videoEl.buffered.end(i);
                        if (end > timeSec + minLead && (start <= timeSec + 0.6 || end - timeSec > minLead)) {
                            return true;
                        }
                    }
                } catch {}
                return false;
            };

            const stabilizeBoundary = () => {
                if (document.hidden) return;
                const nowSec = typeof videoEl.currentTime === 'number' && !Number.isNaN(videoEl.currentTime)
                    ? videoEl.currentTime
                    : 0;

                if (player && rawInput && rawInput.includes('.m3u8')) {
                    this._prefetchUpcomingSegments(player, videoEl, rawInput, 60);
                }

                const hlsInst = videoEl._hlsInstance || videoEl._mobileHlsInstance;
                if (hlsInst && typeof hlsInst.startLoad === 'function') {
                    try { hlsInst.startLoad(nowSec); } catch {}
                }

                if (hasBufferedAheadOf(nowSec, 0.05) || videoEl.readyState >= 2) {
                    this._hideLoaderEl(loaderId);
                    if (videoEl.paused) {
                        const p = videoEl.play();
                        if (p && typeof p.catch === 'function') p.catch(() => {});
                    }
                }
            };

            videoEl.addEventListener('timeupdate', () => {
                if (document.hidden) return;
                const nowSec = typeof videoEl.currentTime === 'number' && !Number.isNaN(videoEl.currentTime)
                    ? videoEl.currentTime
                    : 0;
                try {
                    if (videoEl.buffered && videoEl.buffered.length > 0) {
                        for (let i = 0; i < videoEl.buffered.length; i += 1) {
                            const end = videoEl.buffered.end(i);
                            if (end >= nowSec && end - nowSec <= 0.75) {
                                if (player && rawInput && rawInput.includes('.m3u8')) {
                                    this._prefetchUpcomingSegments(player, videoEl, rawInput, 60);
                                }
                            }
                        }
                    }
                } catch {}
            });

            videoEl.addEventListener('waiting', () => {
                const nowSec = typeof videoEl.currentTime === 'number' && !Number.isNaN(videoEl.currentTime)
                    ? videoEl.currentTime
                    : 0;
                if (hasBufferedAheadOf(nowSec, 0.05) || videoEl.readyState >= 2) {
                    this._hideLoaderEl(loaderId);
                }
                stabilizeBoundary();
                window.setTimeout(stabilizeBoundary, 60);
            });

            videoEl.addEventListener('stalled', () => {
                stabilizeBoundary();
                window.setTimeout(stabilizeBoundary, 80);
            });
        },

        _keepContinuousPlaybackWhileFetching(videoEl, loaderId) {
            if (!videoEl || videoEl._continuousFetchPlaybackBound) return;
            videoEl._continuousFetchPlaybackBound = true;

            const resumeIfBuffered = () => {
                if (document.hidden || !videoEl.paused) return;
                try {
                    const hasBufferedAhead = videoEl.buffered && videoEl.buffered.length > 0 &&
                        videoEl.buffered.end(videoEl.buffered.length - 1) > videoEl.currentTime + 0.1;
                    if (videoEl.readyState >= 2 || hasBufferedAhead) {
                        const p = videoEl.play();
                        if (p && typeof p.catch === 'function') p.catch(() => {});
                        this._hideLoaderEl(loaderId);
                    }
                } catch {}
            };

            videoEl.addEventListener('loadeddata', resumeIfBuffered);
            videoEl.addEventListener('canplay', resumeIfBuffered);
            videoEl.addEventListener('progress', resumeIfBuffered);
            videoEl.addEventListener('waiting', () => {
                window.setTimeout(resumeIfBuffered, 120);
            });
        },

        _storeSegmentInCache(player, key, data, contentType = '') {
            if (!player || !player._segmentCache || !key || !data) return;
            const maxEntries = 240;
            if (player._segmentCache.size >= maxEntries) {
                const oldestKey = player._segmentCache.keys().next().value;
                if (oldestKey !== undefined) {
                    const oldEntry = player._segmentCache.get(oldestKey);
                    if (oldEntry && oldEntry.objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                        try { URL.revokeObjectURL(oldEntry.objectUrl); } catch {}
                    }
                    player._segmentCache.delete(oldestKey);
                }
            }
            player._segmentCache.set(key, {
                data,
                contentType,
                objectUrl: null,
                cachedAt: Date.now()
            });
        },

        _prefetchUpcomingSegments(player, videoEl, rawInput, lookaheadSec = 60) {
            if (!player || !videoEl || !rawInput || !rawInput.includes('.m3u8')) return;
            if (document.hidden || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
            if (!player._canRequestOwnerUrl(rawInput, { allowCrossOriginPrefetch: false })) return;

            const hlsInst = videoEl._hlsInstance || videoEl._mobileHlsInstance;
            if (!hlsInst || !Array.isArray(hlsInst.levels) || hlsInst.levels.length === 0) return;

            if (!videoEl._prefetchInFlight) {
                videoEl._prefetchInFlight = new Set();
            }

            const nowSec = typeof videoEl.currentTime === 'number' && !Number.isNaN(videoEl.currentTime)
                ? videoEl.currentTime
                : 0;
            const maxEndSec = nowSec + lookaheadSec;

            const levelIndex = (typeof hlsInst.currentLevel === 'number' && hlsInst.currentLevel >= 0)
                ? hlsInst.currentLevel
                : (typeof hlsInst.nextLevel === 'number' && hlsInst.nextLevel >= 0)
                    ? hlsInst.nextLevel
                    : 0;

            const details = hlsInst.levels[levelIndex] && hlsInst.levels[levelIndex].details;
            const fragments = details && Array.isArray(details.fragments) ? details.fragments : null;
            if (!fragments || fragments.length === 0) return;

            let prefetchedCount = 0;
            for (let i = 0; i < fragments.length && prefetchedCount < 2; i += 1) {
                const frag = fragments[i];
                if (!frag) continue;

                const fragStart = typeof frag.start === 'number' ? frag.start : 0;
                const fragEnd = fragStart + (typeof frag.duration === 'number' ? frag.duration : 4);
                if (fragEnd < nowSec || fragStart > maxEndSec) continue;

                const rawSegUrl = frag.url || frag.relurl;
                if (!rawSegUrl) continue;

                let resolvedSegUrl = rawSegUrl;
                try { resolvedSegUrl = new URL(rawSegUrl, rawInput).href; } catch {}

                if (!this._isSafeUrl(resolvedSegUrl)) continue;
                if (player._getCachedSegment(resolvedSegUrl) || videoEl._prefetchInFlight.has(resolvedSegUrl)) continue;

                videoEl._prefetchInFlight.add(resolvedSegUrl);
                prefetchedCount += 1;

                player._xhrOrFetchLoad(
                    { url: resolvedSegUrl, responseType: 'arraybuffer' },
                    { loadTimeout: 10000 },
                    {
                        onSuccess: (res) => {
                            if (res && res.data) {
                                this._storeSegmentInCache(player, resolvedSegUrl, res.data, 'application/octet-stream');
                            }
                            videoEl._prefetchInFlight.delete(resolvedSegUrl);
                        },
                        onError: () => videoEl._prefetchInFlight.delete(resolvedSegUrl),
                        onTimeout: () => videoEl._prefetchInFlight.delete(resolvedSegUrl)
                    }
                );
            }
        },

        _bindEarlySegmentPrefetch(player, videoEl, rawInput, lookaheadSec = 60) {
            if (!player || !videoEl || !rawInput || !rawInput.includes('.m3u8')) return;
            if (videoEl._earlyPrefetchBound) return;
            videoEl._earlyPrefetchBound = true;

            let lastPrefetchCheck = 0;
            const runCheck = () => {
                if (document.hidden) return;
                const ts = Date.now();
                if (ts - lastPrefetchCheck < 2000) return;
                lastPrefetchCheck = ts;
                this._prefetchUpcomingSegments(player, videoEl, rawInput, lookaheadSec);
            };

            videoEl.addEventListener('timeupdate', runCheck);
            videoEl.addEventListener('canplay', runCheck);
            videoEl.addEventListener('playing', runCheck);
            videoEl.addEventListener('seeking', () => {
                lastPrefetchCheck = 0;
                runCheck();
            });
        },

        _warmVideoSegmentCache(player, videoEl, rawInput) {
            if (!player || !videoEl || !rawInput || !this._isSafeUrl(rawInput)) return;
            if (videoEl._segmentCacheWarmBound) return;
            videoEl._segmentCacheWarmBound = true;

            if (rawInput.includes('.m3u8')) {
                const hlsInst = videoEl._hlsInstance || videoEl._mobileHlsInstance;
                const HlsClass = window.Hls;
                if (hlsInst && HlsClass && HlsClass.Events && !hlsInst._segmentCacheBound) {
                    hlsInst._segmentCacheBound = true;
                    hlsInst.on(HlsClass.Events.MANIFEST_PARSED, () => {
                        this._storeSegmentInCache(player, `manifest::${rawInput}`, { url: rawInput }, 'application/vnd.apple.mpegurl');
                        this._prefetchUpcomingSegments(player, videoEl, rawInput, 60);
                    });
                    hlsInst.on(HlsClass.Events.FRAG_LOADED, (_ev, data) => {
                        const frag = data && data.frag;
                        const segUrl = frag && (frag.url || frag.relurl);
                        if (!segUrl) return;
                        let resolvedSegUrl = segUrl;
                        try { resolvedSegUrl = new URL(segUrl, rawInput).href; } catch {}
                        if (this._isSafeUrl(resolvedSegUrl) && !player._segmentCache.has(resolvedSegUrl)) {
                            const payload = frag.data ? frag.data : { url: resolvedSegUrl, sn: frag.sn, level: frag.level };
                            this._storeSegmentInCache(player, resolvedSegUrl, payload, 'application/octet-stream');
                        }
                    });
                }
            }
        },

        _attachHlsEngine(videoEl, rawInput, config) {
            if (!videoEl || !rawInput || !rawInput.includes('.m3u8')) return null;

            const canPlayNative = videoEl.canPlayType('application/vnd.apple.mpegurl');
            if (!canPlayNative && window.Hls && window.Hls.isSupported()) {
                if (videoEl._hlsInstance) {
                    try { videoEl._hlsInstance.destroy(); } catch {}
                    videoEl._hlsInstance = null;
                }
                if (videoEl._mobileHlsInstance) {
                    try { videoEl._mobileHlsInstance.destroy(); } catch {}
                    videoEl._mobileHlsInstance = null;
                }

                try {
                    videoEl.removeAttribute('src');
                    videoEl.load();
                } catch {}

                const tunedConfig = VideoPlayer._tuneHlsForSmoothSegments(config);
                const hls = new window.Hls(tunedConfig);
                let networkRecoveries = 0;
                let mediaRecoveries = 0;

                hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
                    try {
                        const p = videoEl.play();
                        if (p && typeof p.catch === 'function') p.catch(() => {});
                    } catch {}
                });

                hls.on(window.Hls.Events.ERROR, (_event, data) => {
                    if (!data || !data.fatal) return;
                    try {
                        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR && networkRecoveries < 2) {
                            networkRecoveries += 1;
                            hls.startLoad();
                        } else if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
                            mediaRecoveries += 1;
                            hls.recoverMediaError();
                        } else {
                            hls.destroy();
                        }
                    } catch {}
                });

                hls.loadSource(rawInput);
                hls.attachMedia(videoEl);
                videoEl._hlsInstance = hls;
                videoEl._mobileHlsInstance = hls;
                VideoPlayer._bindPreSegmentWarmup(VideoPlayer, videoEl, rawInput, VideoPlayer._preSegmentWarmCount);
                return hls;
            }
            return null;
        },

        _applyMobileTrafficPoliteness(player, containerId, container, rawInput, videoEl, loaderId) {
            if (!container) return false;

            const now = Date.now();
            const cacheKey = `${containerId}::${rawInput}`;
            const cached = player._mobileInitCache.get(cacheKey);
            const existingMedia = container.querySelector('video, iframe');

            if (cached && existingMedia && (now - cached.timestamp) < 2500) {
                if (videoEl && videoEl.readyState >= 2) this._hideLoaderEl(loaderId);
                if (videoEl && videoEl.paused && videoEl.readyState >= 2) {
                    const playPromise = videoEl.play();
                    if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => {});
                }
                return true;
            }

            player._mobileInitCache.set(cacheKey, {
                url: rawInput,
                timestamp: now,
                retries: cached ? cached.retries : 0
            });

            if (videoEl && !videoEl._mobilePoliteErrorBound) {
                videoEl._mobilePoliteErrorBound = true;
                videoEl.addEventListener('error', () => {
                    const entry = player._mobileInitCache.get(cacheKey);
                    const currentRetries = entry ? entry.retries : 0;
                    if (currentRetries < 1) {
                        player._mobileInitCache.set(cacheKey, {
                            url: rawInput,
                            timestamp: Date.now(),
                            retries: currentRetries + 1
                        });
                        const loader = document.getElementById(loaderId);
                        if (loader) loader.style.display = 'flex';
                        window.setTimeout(() => {
                            if (videoEl.isConnected && rawInput) {
                                const hlsInst = videoEl._hlsInstance || videoEl._mobileHlsInstance;
                                if (hlsInst && rawInput.includes('.m3u8')) {
                                    try { hlsInst.startLoad(); } catch { videoEl.load(); }
                                } else {
                                    videoEl.load();
                                }
                            }
                        }, 1200);
                    } else {
                        this._hideLoaderEl(loaderId);
                    }
                });
            }

            return false;
        },

        _applyMobileSecurity(container, rawInput) {
            if (!this._isSafeUrl(rawInput)) return false;
            container.querySelectorAll('iframe').forEach((frame) => {
                frame.setAttribute('referrerpolicy', 'no-referrer');
            });
            return true;
        },

        _applyMobileSmoothPlayback(videoEl, rawInput, loaderId) {
            if (!videoEl) return;

            videoEl.setAttribute('playsinline', '');
            videoEl.setAttribute('webkit-playsinline', '');
            videoEl.setAttribute('preload', 'auto');

            const onVisibilityChange = () => {
                const loader = document.getElementById(loaderId);
                const hlsInst = videoEl._hlsInstance || videoEl._mobileHlsInstance;
                if (document.hidden) {
                    VideoPlayer._abortActiveRequests();
                    if (!videoEl.paused) {
                        videoEl.dataset.wasPlayingOnMobile = 'true';
                        videoEl.pause();
                    }
                    if (hlsInst && typeof hlsInst.stopLoad === 'function') {
                        try { hlsInst.stopLoad(); } catch {}
                    }
                } else {
                    if (hlsInst && typeof hlsInst.startLoad === 'function') {
                        try {
                            hlsInst.startLoad(typeof videoEl.currentTime === 'number' ? videoEl.currentTime : -1);
                        } catch {}
                    }
                    if (videoEl.dataset.wasPlayingOnMobile === 'true') {
                        videoEl.dataset.wasPlayingOnMobile = '';
                        if (loader && videoEl.readyState < 3) loader.style.display = 'flex';
                        const playPromise = videoEl.play();
                        if (playPromise && typeof playPromise.catch === 'function') {
                            playPromise.catch(() => { if (loader) loader.style.display = 'none'; });
                        }
                    } else if (videoEl.readyState >= 2 && loader) {
                        loader.style.display = 'none';
                    }
                }
            };

            document.removeEventListener('visibilitychange', videoEl._mobileVisibilityHandler || (() => {}));
            videoEl._mobileVisibilityHandler = onVisibilityChange;
            document.addEventListener('visibilitychange', onVisibilityChange);

            if (rawInput.includes('.m3u8') && !videoEl._hlsInstance && !videoEl._mobileHlsInstance) {
                this._attachHlsEngine(videoEl, rawInput, {
                    enableWorker: true,
                    lowLatencyMode: false,
                    maxBufferLength: 15,
                    maxMaxBufferLength: 30,
                    backBufferLength: 15
                });
            }
        },

        _enhanceMobileSmoothPlayback(videoEl, rawInput, loaderId) {
            if (!videoEl || videoEl._mobileSmoothEnhanced) return;
            videoEl._mobileSmoothEnhanced = true;

            const showLoader = () => {
                if (document.hidden || (videoEl.readyState >= 3 && !videoEl.seeking)) return;
                const loader = document.getElementById(loaderId);
                if (loader) loader.style.display = 'flex';
            };
            const hideLoader = () => {
                const loader = document.getElementById(loaderId);
                if (loader) loader.style.display = 'none';
            };

            videoEl.addEventListener('loadstart', showLoader);
            videoEl.addEventListener('seeking', showLoader);
            videoEl.addEventListener('seeked', () => { if (videoEl.readyState >= 2) hideLoader(); });
            videoEl.addEventListener('canplaythrough', () => {
                hideLoader();
                if (!document.hidden && videoEl.paused && videoEl.readyState >= 3) {
                    const p = videoEl.play();
                    if (p && typeof p.catch === 'function') p.catch(() => {});
                }
            });
            videoEl.addEventListener('playing', hideLoader);
            videoEl.addEventListener('stalled', () => {
                if (document.hidden) return;
                try {
                    if (videoEl.buffered && videoEl.buffered.length > 0) {
                        const end = videoEl.buffered.end(videoEl.buffered.length - 1);
                        if (end > videoEl.currentTime + 0.25 && videoEl.paused) {
                            const p = videoEl.play();
                            if (p && typeof p.catch === 'function') p.catch(() => {});
                        }
                    }
                } catch {}
            });
        },

        init(player, containerId, stream) {
            const container = document.getElementById(containerId);
            if (!container) return;

            const rawInput = this._extractIframeSrc((this._resolveUrl(player, stream || {}) || '').trim());
            const errorHtml = `<div style="position: relative; width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 20px; overflow: hidden; display: flex; align-items: center; justify-content: center; color: #fff; font-family: sans-serif;">Invalid or blocked stream URL</div>`;

            if (!this._isSafeUrl(rawInput)) {
                container.innerHTML = errorHtml;
                return;
            }

            const loaderId = `playerLoader_${containerId}`;
            const videoId = `playerVideo_${containerId}`;
            const existingVideo = document.getElementById(videoId);

            if (this._applyMobileTrafficPoliteness(player, containerId, container, rawInput, existingVideo, loaderId)) return;

            const now = Date.now();
            const prevInit = player._lastInitByContainer.get(containerId);
            if (prevInit && prevInit.url === rawInput && (now - prevInit.timestamp) < 2500 && container.querySelector('video, iframe')) return;
            player._lastInitByContainer.set(containerId, { url: rawInput, timestamp: now });
            player._activeByUrl.set(rawInput, (player._activeByUrl.get(rawInput) || 0) + 1);

            const ytMatch = rawInput.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/);
            const escapedSrc = rawInput.replace(/"/g, '&quot;');
            let embedHtml = `
                <div id="${loaderId}" style="position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; background: rgba(0,0,0,0.9); z-index: 10; transition: opacity 0.4s ease; transform: translateZ(0);">
                    <div style="width: 45px; height: 45px; border: 3px solid rgba(255,255,255,0.15); border-top-color: #fff; border-radius: 50%; animation: playerSpin 0.8s infinite linear;"></div>
                </div>
                <style>@keyframes playerSpin { to { transform: rotate(360deg); } }</style>`;

            if (ytMatch && ytMatch[1]) {
                embedHtml += `<iframe src="https://www.youtube-nocookie.com/embed/${ytMatch[1]}?autoplay=1&playsinline=1" referrerpolicy="no-referrer" style="width:100%;height:100%;border:0;border-radius:20px;transform:translateZ(0);will-change:transform;" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen onload="document.getElementById('${loaderId}').style.display='none';"></iframe>`;
            } else if (rawInput.match(/\.(mp4|webm|ogg|mov)(\?.*)?$/i) || rawInput.includes('.m3u8')) {
                embedHtml += `<video id="${videoId}" src="${escapedSrc}" preload="auto" controls autoplay playsinline webkit-playsinline muted style="width:100%;height:100%;border-radius:20px;object-fit:contain;touch-action:manipulation;transform:translateZ(0);will-change:transform;" onloadeddata="document.getElementById('${loaderId}').style.display='none';" oncanplay="document.getElementById('${loaderId}').style.display='none';" onplaying="document.getElementById('${loaderId}').style.display='none';" onwaiting="document.getElementById('${loaderId}').style.display='flex';" onstalled="document.getElementById('${loaderId}').style.display='flex';"></video>`;
            } else {
                embedHtml += `<iframe src="${escapedSrc}" referrerpolicy="no-referrer" style="width:100%;height:100%;border:0;border-radius:20px;transform:translateZ(0);will-change:transform;" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen onload="document.getElementById('${loaderId}').style.display='none';"></iframe>`;
            }

            container.innerHTML = `<div style="position: relative; width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 20px; overflow: hidden; -webkit-overflow-scrolling: touch; transform: translateZ(0);">${embedHtml}</div>`;

            if (!this._applyMobileSecurity(container, rawInput)) {
                container.innerHTML = errorHtml;
                return;
            }

            const videoEl = document.getElementById(videoId);
            if (videoEl && rawInput.includes('.m3u8')) {
                this._attachHlsEngine(videoEl, rawInput, { enableWorker: true, lowLatencyMode: false, maxBufferLength: 30, maxMaxBufferLength: 60 });
            }

            this._bindLoaderLifecycle(container, videoEl, loaderId);
            this._smoothSegmentBoundaryTransition(player, videoEl, rawInput, loaderId);
            this._keepContinuousPlaybackWhileFetching(videoEl, loaderId);
            this._applyMobileTrafficPoliteness(player, containerId, container, rawInput, videoEl, loaderId);
            this._applyMobileSmoothPlayback(videoEl, rawInput, loaderId);
            this._enhanceMobileSmoothPlayback(videoEl, rawInput, loaderId);
            this._warmVideoSegmentCache(player, videoEl, rawInput);
            this._bindEarlySegmentPrefetch(player, videoEl, rawInput, 60);
        }
    },

    _isMobileBrowser() {
        try {
            if (navigator.userAgentData && typeof navigator.userAgentData.mobile === 'boolean') return navigator.userAgentData.mobile;
            const ua = navigator.userAgent || '';
            return Boolean(/Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua) || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches));
        } catch {
            return false;
        }
    },

    _applyMobileTrafficPoliteness(containerId, container, rawInput, videoEl, loaderId) {
        if (!this._isMobileBrowser() || !container) return false;
        return this.MobileSection._applyMobileTrafficPoliteness(this, containerId, container, rawInput, videoEl, loaderId);
    },

    _applyMobileSecurity(container, rawInput) {
        container.querySelectorAll('iframe').forEach((frame) => frame.setAttribute('referrerpolicy', 'no-referrer'));
        return this._isSafeUrl(rawInput);
    },

    _applyMobileSmoothPlayback(videoEl, rawInput, loaderId) {
        if (!this._isMobileBrowser() || !videoEl) return;
        this.MobileSection._applyMobileSmoothPlayback(videoEl, rawInput, loaderId);
    },

    _applyWebSmoothPlayback(videoEl, rawInput, loaderId) {
        if (!videoEl || videoEl._webSmoothBound) return;
        videoEl._webSmoothBound = true;

        const onVisibilityChange = () => {
            const loader = document.getElementById(loaderId);
            const hlsInst = videoEl._hlsInstance || videoEl._mobileHlsInstance;
            if (document.hidden) {
                this._abortActiveRequests();
                if (!videoEl.paused) {
                    videoEl.dataset.wasPlayingOnWeb = 'true';
                    videoEl.pause();
                }
                if (hlsInst && typeof hlsInst.stopLoad === 'function') {
                    try { hlsInst.stopLoad(); } catch {}
                }
            } else {
                if (hlsInst && typeof hlsInst.startLoad === 'function') {
                    try { hlsInst.startLoad(typeof videoEl.currentTime === 'number' ? videoEl.currentTime : -1); } catch {}
                }
                if (videoEl.dataset.wasPlayingOnWeb === 'true') {
                    videoEl.dataset.wasPlayingOnWeb = '';
                    if (loader && videoEl.readyState < 3) loader.style.display = 'flex';
                    const playPromise = videoEl.play();
                    if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => { if (loader) loader.style.display = 'none'; });
                } else if (videoEl.readyState >= 2 && loader) {
                    loader.style.display = 'none';
                }
            }
        };

        document.removeEventListener('visibilitychange', videoEl._webVisibilityHandler || (() => {}));
        videoEl._webVisibilityHandler = onVisibilityChange;
        document.addEventListener('visibilitychange', onVisibilityChange);

        videoEl.addEventListener('stalled', () => {
            if (document.hidden) return;
            try {
                if (videoEl.buffered && videoEl.buffered.length > 0 && videoEl.buffered.end(videoEl.buffered.length - 1) > videoEl.currentTime + 0.25 && videoEl.paused) {
                    const p = videoEl.play();
                    if (p && typeof p.catch === 'function') p.catch(() => {});
                }
            } catch {}
        });
    },

    _isSafeUrl: (url) => VideoPlayer.MobileSection._isSafeUrl(url),
    _resolveUrl: (stream) => VideoPlayer.MobileSection._resolveUrl(VideoPlayer, stream),

    init(containerId, stream) {
        if (this._isMobileBrowser()) {
            this.MobileSection.init(this, containerId, stream);
            return;
        }

        const container = document.getElementById(containerId);
        if (!container) return;

        const rawInput = this.MobileSection._extractIframeSrc((this._resolveUrl(stream || {}) || '').trim());
        const errorHtml = `<div style="position: relative; width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 20px; overflow: hidden; display: flex; align-items: center; justify-content: center; color: #fff; font-family: sans-serif;">Invalid or blocked stream URL</div>`;

        if (!this._isSafeUrl(rawInput)) {
            container.innerHTML = errorHtml;
            return;
        }

        const loaderId = `playerLoader_${containerId}`;
        const videoId = `playerVideo_${containerId}`;
        const existingVideo = document.getElementById(videoId);
        if (this._applyMobileTrafficPoliteness(containerId, container, rawInput, existingVideo, loaderId)) return;

        const now = Date.now();
        const prevInit = this._lastInitByContainer.get(containerId);
        if (prevInit && prevInit.url === rawInput && (now - prevInit.timestamp) < 1500 && container.querySelector('video, iframe')) return;
        this._lastInitByContainer.set(containerId, { url: rawInput, timestamp: now });
        this._activeByUrl.set(rawInput, (this._activeByUrl.get(rawInput) || 0) + 1);

        const ytMatch = rawInput.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/);
        const escapedSrc = rawInput.replace(/"/g, '&quot;');
        let embedHtml = `
            <div id="${loaderId}" style="position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; background: rgba(0,0,0,0.9); z-index: 10; transition: opacity 0.4s ease; transform: translateZ(0);">
                <div style="width: 45px; height: 45px; border: 3px solid rgba(255,255,255,0.15); border-top-color: #fff; border-radius: 50%; animation: playerSpin 0.8s infinite linear;"></div>
            </div>
            <style>@keyframes playerSpin { to { transform: rotate(360deg); } }</style>`;

        if (ytMatch && ytMatch[1]) {
            embedHtml += `<iframe src="https://www.youtube-nocookie.com/embed/${ytMatch[1]}?autoplay=1&playsinline=1" referrerpolicy="no-referrer" style="width:100%;height:100%;border:0;border-radius:20px;transform:translateZ(0);will-change:transform;" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen onload="document.getElementById('${loaderId}').style.display='none';"></iframe>`;
        } else if (rawInput.match(/\.(mp4|webm|ogg|mov)(\?.*)?$/i) || rawInput.includes('.m3u8')) {
            embedHtml += `<video id="${videoId}" src="${escapedSrc}" preload="auto" controls autoplay playsinline webkit-playsinline muted style="width:100%;height:100%;border-radius:20px;object-fit:contain;touch-action:manipulation;transform:translateZ(0);will-change:transform;" onloadeddata="document.getElementById('${loaderId}').style.display='none';" oncanplay="document.getElementById('${loaderId}').style.display='none';" onplaying="document.getElementById('${loaderId}').style.display='none';" onwaiting="document.getElementById('${loaderId}').style.display='flex';" onstalled="document.getElementById('${loaderId}').style.display='flex';"></video>`;
        } else {
            embedHtml += `<iframe src="${escapedSrc}" referrerpolicy="no-referrer" style="width:100%;height:100%;border:0;border-radius:20px;transform:translateZ(0);will-change:transform;" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen onload="document.getElementById('${loaderId}').style.display='none';"></iframe>`;
        }

        container.innerHTML = `<div style="position: relative; width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 20px; overflow: hidden; -webkit-overflow-scrolling: touch; transform: translateZ(0);">${embedHtml}</div>`;

        if (!this._applyMobileSecurity(container, rawInput)) {
            container.innerHTML = errorHtml;
            return;
        }

        const videoEl = document.getElementById(videoId);
        if (videoEl && rawInput.includes('.m3u8')) {
            this.MobileSection._attachHlsEngine(videoEl, rawInput, { enableWorker: true, lowLatencyMode: false, maxBufferLength: 30, maxMaxBufferLength: 60 });
        }

        this.MobileSection._bindLoaderLifecycle(container, videoEl, loaderId);
        this.MobileSection._smoothSegmentBoundaryTransition(this, videoEl, rawInput, loaderId);
        this.MobileSection._keepContinuousPlaybackWhileFetching(videoEl, loaderId);
        this._applyMobileTrafficPoliteness(containerId, container, rawInput, videoEl, loaderId);
        this._applyMobileSmoothPlayback(videoEl, rawInput, loaderId);
        this._applyWebSmoothPlayback(videoEl, rawInput, loaderId);
        this.MobileSection._warmVideoSegmentCache(this, videoEl, rawInput);
        this.MobileSection._bindEarlySegmentPrefetch(this, videoEl, rawInput, 60);
    }
};
