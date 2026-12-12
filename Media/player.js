const VideoPlayer = {
    _streams: new Map(),
    _lastInitByContainer: new Map(),
    _activeByUrl: new Map(),
    _mobileInitCache: new Map(),
    _segmentCache: new Map(),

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

        _resolveUrl(player, stream) {
            if (!stream) return '';

            // Support multiple URLs: stream.urls can be an array of strings or { id/key, url } items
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

            // Store stream entries internally rather than echoing raw URLs back to callers
            const token = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
            const safeList = ordered.filter((u) => {
                let clean = String(u).trim();
                if (clean.toLowerCase().includes('<iframe') && clean.includes('src=')) {
                    const m = clean.match(/src=["']([^"']+)["']/i);
                    if (m && m[1]) clean = m[1].trim();
                }
                return this._isSafeUrl(clean);
            });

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
                videoEl.addEventListener('waiting', showOnBuffering);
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

            // Watchdog so the spinner never stays stuck if an event is skipped or delayed
            if (container._loaderWatchdogTimer) {
                window.clearTimeout(container._loaderWatchdogTimer);
            }
            container._loaderWatchdogTimer = window.setTimeout(() => {
                if (!container.isConnected) return;
                if (videoEl) {
                    if (videoEl.readyState >= 2 || !videoEl.paused || videoEl.error) {
                        hide();
                    } else {
                        hide();
                    }
                } else {
                    hide();
                }
            }, 3500);
        },

        _enableTimelineHistoryCache(player, videoEl, rawInput, loaderId) {
            if (!player || !videoEl || !rawInput || videoEl._timelineHistoryCacheBound) return;
            videoEl._timelineHistoryCacheBound = true;

            const storageKey = `vp_seen_ranges::${rawInput}`;
            const watchedBuckets = new Set();

            try {
                if (typeof sessionStorage !== 'undefined') {
                    const rawSaved = sessionStorage.getItem(storageKey);
                    if (rawSaved) {
                        const parsed = JSON.parse(rawSaved);
                        if (Array.isArray(parsed)) {
                            for (let i = 0; i < parsed.length; i += 1) {
                                watchedBuckets.add(parsed[i]);
                            }
                        }
                    }
                }
            } catch {}

            const persistBuckets = () => {
                try {
                    if (typeof sessionStorage !== 'undefined') {
                        const arr = Array.from(watchedBuckets).slice(-300);
                        sessionStorage.setItem(storageKey, JSON.stringify(arr));
                    }
                } catch {}
            };

            const recordCurrentPosition = () => {
                const nowSec = typeof videoEl.currentTime === 'number' && !Number.isNaN(videoEl.currentTime)
                    ? videoEl.currentTime
                    : 0;
                if (nowSec < 0) return;

                const bucket = Math.floor(nowSec / 4);
                const beforeSize = watchedBuckets.size;
                watchedBuckets.add(bucket);

                this._storeSegmentInCache(player, `timeline::${rawInput}::b${bucket}`, {
                    url: rawInput,
                    timeSec: nowSec,
                    bucket
                }, 'application/x-video-timeline');

                if (watchedBuckets.size !== beforeSize && watchedBuckets.size % 3 === 0) {
                    persistBuckets();
                }
            };

            const isPreviouslyViewedTime = (targetSec) => {
                if (typeof targetSec !== 'number' || Number.isNaN(targetSec) || targetSec < 0) return false;
                const bucket = Math.floor(targetSec / 4);
                return watchedBuckets.has(bucket) || watchedBuckets.has(bucket - 1) || watchedBuckets.has(bucket + 1);
            };

            videoEl.addEventListener('timeupdate', recordCurrentPosition);
            videoEl.addEventListener('pause', () => {
                recordCurrentPosition();
                persistBuckets();
            });

            let lastTimeBeforeSeek = 0;
            videoEl.addEventListener('timeupdate', () => {
                if (!videoEl.seeking && typeof videoEl.currentTime === 'number' && !Number.isNaN(videoEl.currentTime)) {
                    lastTimeBeforeSeek = videoEl.currentTime;
                }
            });

            videoEl.addEventListener('seeking', () => {
                const targetSec = typeof videoEl.currentTime === 'number' && !Number.isNaN(videoEl.currentTime)
                    ? videoEl.currentTime
                    : 0;
                const wentBackward = targetSec < lastTimeBeforeSeek - 0.25;
                if (wentBackward || isPreviouslyViewedTime(targetSec)) {
                    if (rawInput.includes('.m3u8')) {
                        this._prefetchUpcomingSegments(player, videoEl, rawInput, 120);
                    }
                    const hlsInst = videoEl._hlsInstance || videoEl._mobileHlsInstance;
                    if (hlsInst && typeof hlsInst.startLoad === 'function') {
                        try { hlsInst.startLoad(targetSec); } catch {}
                    }
                }
            });

            videoEl.addEventListener('seeked', () => {
                const targetSec = typeof videoEl.currentTime === 'number' && !Number.isNaN(videoEl.currentTime)
                    ? videoEl.currentTime
                    : 0;
                if (isPreviouslyViewedTime(targetSec)) {
                    this._hideLoaderEl(loaderId);
                    if (!document.hidden && videoEl.paused) {
                        const p = videoEl.play();
                        if (p && typeof p.catch === 'function') p.catch(() => {});
                    }
                }
            });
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
                    this._prefetchUpcomingSegments(player, videoEl, rawInput, 120);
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
                                    this._prefetchUpcomingSegments(player, videoEl, rawInput, 120);
                                }
                                const hlsInst = videoEl._hlsInstance || videoEl._mobileHlsInstance;
                                if (hlsInst && typeof hlsInst.startLoad === 'function') {
                                    try { hlsInst.startLoad(nowSec); } catch {}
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

        _prefetchUpcomingSegments(player, videoEl, rawInput, lookaheadSec = 120) {
            if (!player || !videoEl || !rawInput || !rawInput.includes('.m3u8')) return;
            if (document.hidden || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
            if (typeof fetch !== 'function') return;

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

            const level = hlsInst.levels[levelIndex];
            const details = level && level.details;
            const fragments = details && Array.isArray(details.fragments) ? details.fragments : null;
            if (!fragments || fragments.length === 0) return;

            let prefetchedCount = 0;
            const maxConcurrentPrefetch = 3;

            for (let i = 0; i < fragments.length; i += 1) {
                if (prefetchedCount >= maxConcurrentPrefetch) break;
                const frag = fragments[i];
                if (!frag) continue;

                const fragStart = typeof frag.start === 'number' ? frag.start : 0;
                const fragDuration = typeof frag.duration === 'number' ? frag.duration : 4;
                const fragEnd = fragStart + fragDuration;

                if (fragEnd < nowSec || fragStart > maxEndSec) continue;

                const rawSegUrl = frag.url || frag.relurl;
                if (!rawSegUrl) continue;

                let resolvedSegUrl = rawSegUrl;
                try {
                    resolvedSegUrl = new URL(rawSegUrl, rawInput).href;
                } catch {}

                if (!this._isSafeUrl(resolvedSegUrl)) continue;
                if (player._segmentCache.has(resolvedSegUrl) || videoEl._prefetchInFlight.has(resolvedSegUrl)) continue;

                videoEl._prefetchInFlight.add(resolvedSegUrl);
                prefetchedCount += 1;

                fetch(resolvedSegUrl, { mode: 'cors', credentials: 'same-origin' })
                    .then((res) => {
                        if (!res.ok) throw new Error('Segment prefetch failed');
                        return res.arrayBuffer();
                    })
                    .then((buf) => {
                        if (buf && buf.byteLength > 0) {
                            this._storeSegmentInCache(player, resolvedSegUrl, buf, 'video/mp2t');
                        }
                    })
                    .catch(() => {
                        // Ignore CORS or network prefetch errors; Hls.js loads segments normally
                    })
                    .finally(() => {
                        if (videoEl._prefetchInFlight) {
                            videoEl._prefetchInFlight.delete(resolvedSegUrl);
                        }
                    });
            }
        },

        _bindEarlySegmentPrefetch(player, videoEl, rawInput, lookaheadSec = 120) {
            if (!player || !videoEl || !rawInput || !rawInput.includes('.m3u8')) return;
            if (videoEl._earlyPrefetchBound) return;
            videoEl._earlyPrefetchBound = true;

            let lastPrefetchCheck = 0;
            const runCheck = () => {
                if (document.hidden) return;
                const ts = Date.now();
                if (ts - lastPrefetchCheck < 1200) return;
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

            const warmDirectFile = () => {
                if (player._segmentCache.has(rawInput)) {
                    const cached = player._segmentCache.get(rawInput);
                    if (cached && cached.blob && !cached.objectUrl && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                        try {
                            cached.objectUrl = URL.createObjectURL(cached.blob);
                        } catch {}
                    }
                    if (cached && cached.objectUrl && videoEl.currentSrc !== cached.objectUrl) {
                        const prevTime = videoEl.currentTime || 0;
                        const wasPaused = videoEl.paused;
                        videoEl.src = cached.objectUrl;
                        videoEl.addEventListener('loadedmetadata', () => {
                            try {
                                if (prevTime > 0 && videoEl.duration && prevTime < videoEl.duration) {
                                    videoEl.currentTime = prevTime;
                                }
                                if (!wasPaused) {
                                    const p = videoEl.play();
                                    if (p && typeof p.catch === 'function') p.catch(() => {});
                                }
                            } catch {}
                        }, { once: true });
                    }
                    return;
                }

                if (typeof fetch !== 'function') return;
                fetch(rawInput, { mode: 'cors', credentials: 'same-origin' })
                    .then((res) => {
                        if (!res.ok) throw new Error('Network response not ok');
                        return res.blob();
                    })
                    .then((blob) => {
                        if (!blob || blob.size === 0) return;
                        let objectUrl = null;
                        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                            try { objectUrl = URL.createObjectURL(blob); } catch {}
                        }
                        this._storeSegmentInCache(player, rawInput, blob, blob.type || '');
                        const entry = player._segmentCache.get(rawInput);
                        if (entry) {
                            entry.blob = blob;
                            entry.objectUrl = objectUrl;
                        }
                    })
                    .catch(() => {
                        // Ignore CORS or offline fetch failures; browser media cache still handles playback
                    });
            };

            const warmHlsSegments = (hlsInst) => {
                if (!hlsInst || typeof fetch !== 'function' || hlsInst._segmentCacheBound) return;
                hlsInst._segmentCacheBound = true;

                const HlsClass = window.Hls;
                if (!HlsClass || !HlsClass.Events) return;

                hlsInst.on(HlsClass.Events.MANIFEST_PARSED, () => {
                    this._storeSegmentInCache(player, `manifest::${rawInput}`, { url: rawInput }, 'application/vnd.apple.mpegurl');
                    this._prefetchUpcomingSegments(player, videoEl, rawInput, 120);
                });

                hlsInst.on(HlsClass.Events.FRAG_LOADED, (_ev, data) => {
                    const frag = data && data.frag;
                    const segUrl = frag && (frag.url || frag.relurl);
                    if (!segUrl) return;
                    let resolvedSegUrl = segUrl;
                    try {
                        resolvedSegUrl = new URL(segUrl, rawInput).href;
                    } catch {}
                    if (!this._isSafeUrl(resolvedSegUrl)) return;

                    if (!player._segmentCache.has(resolvedSegUrl)) {
                        const payload = frag.data ? frag.data : { url: resolvedSegUrl, sn: frag.sn, level: frag.level };
                        this._storeSegmentInCache(player, resolvedSegUrl, payload, 'video/mp2t');
                    }
                    this._prefetchUpcomingSegments(player, videoEl, rawInput, 120);
                });
            };

            if (rawInput.includes('.m3u8')) {
                const hlsInst = videoEl._hlsInstance || videoEl._mobileHlsInstance;
                if (hlsInst) {
                    warmHlsSegments(hlsInst);
                }
            } else if (rawInput.match(/\.(mp4|webm|ogg|mov)(\?.*)?$/i)) {
                videoEl.addEventListener('canplay', warmDirectFile, { once: true });
                warmDirectFile();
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

                // Clear direct src so Hls.js manages source loading cleanly
                try {
                    videoEl.removeAttribute('src');
                    videoEl.load();
                } catch {}

                const hls = new window.Hls(config);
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

            // Deduplicate & pace repeated mobile init() calls while reusing already-loaded media
            if (cached && existingMedia && (now - cached.timestamp) < 2500) {
                if (videoEl && videoEl.readyState >= 2) {
                    this._hideLoaderEl(loaderId);
                }
                if (videoEl && videoEl.paused && videoEl.readyState >= 2) {
                    const playPromise = videoEl.play();
                    if (playPromise && typeof playPromise.catch === 'function') {
                        playPromise.catch(() => {});
                    }
                }
                return true;
            }

            player._mobileInitCache.set(cacheKey, {
                url: rawInput,
                timestamp: now,
                retries: cached ? cached.retries : 0
            });

            // Staggered retry on mobile media error without any fetch/HEAD probe requests to the host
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
                                    try {
                                        hlsInst.startLoad();
                                    } catch {
                                        videoEl.load();
                                    }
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

            // Enforce consistent web-browser security rules on mobile (HTTPS/HTTP only, no referrer leak on iframes)
            const iframes = container.querySelectorAll('iframe');
            iframes.forEach((frame) => {
                frame.setAttribute('referrerpolicy', 'no-referrer');
            });
            return true;
        },

        _applyMobileSmoothPlayback(videoEl, rawInput, loaderId) {
            if (!videoEl) return;

            videoEl.setAttribute('playsinline', '');
            videoEl.setAttribute('webkit-playsinline', '');
            videoEl.setAttribute('preload', 'auto');

            // Pause background buffering & playback when hidden; resume loading/play when returning
            const onVisibilityChange = () => {
                const loader = document.getElementById(loaderId);
                const hlsInst = videoEl._hlsInstance || videoEl._mobileHlsInstance;
                if (document.hidden) {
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
                            playPromise.catch(() => {
                                if (loader) loader.style.display = 'none';
                            });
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
                if (document.hidden) return;
                if (videoEl.readyState >= 3 && !videoEl.seeking) return;
                const loader = document.getElementById(loaderId);
                if (loader) loader.style.display = 'flex';
            };

            const hideLoader = () => {
                const loader = document.getElementById(loaderId);
                if (loader) loader.style.display = 'none';
            };

            const tryResumeIfReady = () => {
                if (!document.hidden && videoEl.paused && videoEl.readyState >= 3) {
                    const p = videoEl.play();
                    if (p && typeof p.catch === 'function') {
                        p.catch(() => {});
                    }
                }
            };

            videoEl.addEventListener('loadstart', showLoader);
            videoEl.addEventListener('seeking', showLoader);
            videoEl.addEventListener('seeked', () => {
                if (videoEl.readyState >= 2) hideLoader();
            });
            videoEl.addEventListener('canplaythrough', () => {
                hideLoader();
                tryResumeIfReady();
            });
            videoEl.addEventListener('playing', hideLoader);

            // Smooth stall nudge for mobile connections when buffered range is already ahead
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

            const resolvedCandidate = this._resolveUrl(player, stream || {});
            let rawInput = (resolvedCandidate || '').trim();

            // Robustly parse and extract src if a full iframe embed code snippet was pasted
            if (rawInput.toLowerCase().includes('<iframe') && rawInput.includes('src=')) {
                const srcMatch = rawInput.match(/src=["']([^"']+)["']/i);
                if (srcMatch && srcMatch[1]) {
                    rawInput = srcMatch[1].trim();
                }
            }

            if (!this._isSafeUrl(rawInput)) {
                container.innerHTML = `<div style="position: relative; width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 20px; overflow: hidden; display: flex; align-items: center; justify-content: center; color: #fff; font-family: sans-serif;">Invalid or blocked stream URL</div>`;
                return;
            }

            const loaderId = `playerLoader_${containerId}`;
            const videoId = `playerVideo_${containerId}`;

            // Reuse already-mounted media on mobile when called repeatedly within the polite cooldown window
            const existingVideo = document.getElementById(videoId);
            if (this._applyMobileTrafficPoliteness(player, containerId, container, rawInput, existingVideo, loaderId)) {
                return;
            }

            // Prevent rapid repeated re-initialization with the same URL on the same container
            const now = Date.now();
            const prevInit = player._lastInitByContainer.get(containerId);
            if (prevInit && prevInit.url === rawInput && (now - prevInit.timestamp) < 2500 && container.querySelector('video, iframe')) {
                return;
            }
            player._lastInitByContainer.set(containerId, { url: rawInput, timestamp: now });

            // Track active usage count per URL gently without sending extra network requests
            const currentCount = player._activeByUrl.get(rawInput) || 0;
            player._activeByUrl.set(rawInput, currentCount + 1);

            let embedHtml = `
                <div id="${loaderId}" style="position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; background: rgba(0,0,0,0.9); z-index: 10; transition: opacity 0.4s ease; transform: translateZ(0);">
                    <div style="width: 45px; height: 45px; border: 3px solid rgba(255,255,255,0.15); border-top-color: #fff; border-radius: 50%; animation: playerSpin 0.8s infinite linear;"></div>
                </div>
                <style>@keyframes playerSpin { to { transform: rotate(360deg); } }</style>`;

            const ytMatch = rawInput.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/);
            const escapedSrc = rawInput.replace(/"/g, '&quot;');

            if (ytMatch && ytMatch[1]) {
                embedHtml += `<iframe src="https://www.youtube-nocookie.com/embed/${ytMatch[1]}?autoplay=1&playsinline=1" style="width:100%;height:100%;border:0;border-radius:20px;transform:translateZ(0);will-change:transform;" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen onload="document.getElementById('${loaderId}').style.display='none';"></iframe>`;
            } else if (rawInput.match(/\.(mp4|webm|ogg|mov)(\?.*)?$/i) || rawInput.includes('.m3u8')) {
                // Robust direct video stream & HLS player with full mobile support & hardware acceleration
                embedHtml += `<video id="${videoId}" src="${escapedSrc}" preload="auto" controls autoplay playsinline webkit-playsinline muted style="width:100%;height:100%;border-radius:20px;object-fit:contain;touch-action:manipulation;transform:translateZ(0);will-change:transform;" onloadeddata="document.getElementById('${loaderId}').style.display='none';" oncanplay="document.getElementById('${loaderId}').style.display='none';" onplaying="document.getElementById('${loaderId}').style.display='none';" onwaiting="document.getElementById('${loaderId}').style.display='flex';" onstalled="document.getElementById('${loaderId}').style.display='flex';"></video>`;
            } else {
                embedHtml += `<iframe src="${escapedSrc}" style="width:100%;height:100%;border:0;border-radius:20px;transform:translateZ(0);will-change:transform;" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen onload="document.getElementById('${loaderId}').style.display='none';"></iframe>`;
            }

            container.innerHTML = `<div style="position: relative; width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 20px; overflow: hidden; -webkit-overflow-scrolling: touch; transform: translateZ(0);">${embedHtml}</div>`;

            if (!this._applyMobileSecurity(container, rawInput)) {
                container.innerHTML = `<div style="position: relative; width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 20px; overflow: hidden; display: flex; align-items: center; justify-content: center; color: #fff; font-family: sans-serif;">Invalid or blocked stream URL</div>`;
                return;
            }

            // Attach hls.js if available for .m3u8 streams in non-native HLS browsers
            const videoEl = document.getElementById(videoId);
            if (videoEl && rawInput.includes('.m3u8')) {
                this._attachHlsEngine(videoEl, rawInput, {
                    enableWorker: true,
                    lowLatencyMode: false,
                    maxBufferLength: 30,
                    maxMaxBufferLength: 60
                });
            }

            this._bindLoaderLifecycle(container, videoEl, loaderId);
            this._enableTimelineHistoryCache(player, videoEl, rawInput, loaderId);
            this._smoothSegmentBoundaryTransition(player, videoEl, rawInput, loaderId);
            this._keepContinuousPlaybackWhileFetching(videoEl, loaderId);
            this._applyMobileTrafficPoliteness(player, containerId, container, rawInput, videoEl, loaderId);
            this._applyMobileSmoothPlayback(videoEl, rawInput, loaderId);
            this._enhanceMobileSmoothPlayback(videoEl, rawInput, loaderId);
            this._warmVideoSegmentCache(player, videoEl, rawInput);
            this._bindEarlySegmentPrefetch(player, videoEl, rawInput, 120);
        }
    },

    _isMobileBrowser() {
        try {
            if (navigator.userAgentData && typeof navigator.userAgentData.mobile === 'boolean') {
                return navigator.userAgentData.mobile;
            }
            const ua = navigator.userAgent || '';
            const isMobileUA = /Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua);
            const hasCoarsePointer = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
            return Boolean(isMobileUA || hasCoarsePointer);
        } catch {
            return false;
        }
    },

    _applyMobileTrafficPoliteness(containerId, container, rawInput, videoEl, loaderId) {
        if (!this._isMobileBrowser() || !container) return false;
        return this.MobileSection._applyMobileTrafficPoliteness(this, containerId, container, rawInput, videoEl, loaderId);
    },

    _applyMobileSecurity(container, rawInput) {
        if (!this._isMobileBrowser()) return true;
        return this.MobileSection._applyMobileSecurity(container, rawInput);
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
                if (!videoEl.paused) {
                    videoEl.dataset.wasPlayingOnWeb = 'true';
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
                if (videoEl.dataset.wasPlayingOnWeb === 'true') {
                    videoEl.dataset.wasPlayingOnWeb = '';
                    if (loader && videoEl.readyState < 3) loader.style.display = 'flex';
                    const playPromise = videoEl.play();
                    if (playPromise && typeof playPromise.catch === 'function') {
                        playPromise.catch(() => {
                            if (loader) loader.style.display = 'none';
                        });
                    }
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

    _resolveUrl(stream) {
        if (!stream) return '';

        // Support multiple URLs: stream.urls can be an array of strings or { id/key, url } items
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

        // Store stream entries internally rather than echoing raw URLs back to callers
        const token = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        const safeList = ordered.filter((u) => {
            let clean = String(u).trim();
            if (clean.toLowerCase().includes('<iframe') && clean.includes('src=')) {
                const m = clean.match(/src=["']([^"']+)["']/i);
                if (m && m[1]) clean = m[1].trim();
            }
            return this._isSafeUrl(clean);
        });

        this._streams.set(token, safeList);
        return safeList[0] || '';
    },

    init(containerId, stream) {
        if (this._isMobileBrowser()) {
            this.MobileSection.init(this, containerId, stream);
            return;
        }

        const container = document.getElementById(containerId);
        if (!container) return;

        const resolvedCandidate = this._resolveUrl(stream || {});
        let rawInput = (resolvedCandidate || '').trim();

        // Robustly parse and extract src if a full iframe embed code snippet was pasted
        if (rawInput.toLowerCase().includes('<iframe') && rawInput.includes('src=')) {
            const srcMatch = rawInput.match(/src=["']([^"']+)["']/i);
            if (srcMatch && srcMatch[1]) {
                rawInput = srcMatch[1].trim();
            }
        }

        if (!this._isSafeUrl(rawInput)) {
            container.innerHTML = `<div style="position: relative; width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 20px; overflow: hidden; display: flex; align-items: center; justify-content: center; color: #fff; font-family: sans-serif;">Invalid or blocked stream URL</div>`;
            return;
        }

        const loaderId = `playerLoader_${containerId}`;
        const videoId = `playerVideo_${containerId}`;

        // Reuse already-mounted media on mobile when called repeatedly within the polite cooldown window
        const existingVideo = document.getElementById(videoId);
        if (this._applyMobileTrafficPoliteness(containerId, container, rawInput, existingVideo, loaderId)) {
            return;
        }

        // Prevent rapid repeated re-initialization with the same URL on the same container
        const now = Date.now();
        const prevInit = player._lastInitByContainer.get(containerId);
        const cooldownMs = this._isMobileBrowser() ? 2500 : 1500;
        if (prevInit && prevInit.url === rawInput && (now - prevInit.timestamp) < cooldownMs && container.querySelector('video, iframe')) {
            return;
        }
        this._lastInitByContainer.set(containerId, { url: rawInput, timestamp: now });

        // Track active usage count per URL gently without sending extra network requests
        const currentCount = player._activeByUrl.get(rawInput) || 0;
        player._activeByUrl.set(rawInput, currentCount + 1);

        let embedHtml = `
            <div id="${loaderId}" style="position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; background: rgba(0,0,0,0.9); z-index: 10; transition: opacity 0.4s ease; transform: translateZ(0);">
                <div style="width: 45px; height: 45px; border: 3px solid rgba(255,255,255,0.15); border-top-color: #fff; border-radius: 50%; animation: playerSpin 0.8s infinite linear;"></div>
            </div>
            <style>@keyframes playerSpin { to { transform: rotate(360deg); } }</style>`;

        const ytMatch = rawInput.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/);
        const escapedSrc = rawInput.replace(/"/g, '&quot;');

        if (ytMatch && ytMatch[1]) {
            embedHtml += `<iframe src="https://www.youtube-nocookie.com/embed/${ytMatch[1]}?autoplay=1&playsinline=1" style="width:100%;height:100%;border:0;border-radius:20px;transform:translateZ(0);will-change:transform;" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen onload="document.getElementById('${loaderId}').style.display='none';"></iframe>`;
        } else if (rawInput.match(/\.(mp4|webm|ogg|mov)(\?.*)?$/i) || rawInput.includes('.m3u8')) {
            // Robust direct video stream & HLS player with full mobile support & hardware acceleration
            embedHtml += `<video id="${videoId}" src="${escapedSrc}" preload="auto" controls autoplay playsinline webkit-playsinline muted style="width:100%;height:100%;border-radius:20px;object-fit:contain;touch-action:manipulation;transform:translateZ(0);will-change:transform;" onloadeddata="document.getElementById('${loaderId}').style.display='none';" oncanplay="document.getElementById('${loaderId}').style.display='none';" onplaying="document.getElementById('${loaderId}').style.display='none';" onwaiting="document.getElementById('${loaderId}').style.display='flex';" onstalled="document.getElementById('${loaderId}').style.display='flex';"></video>`;
        } else {
            embedHtml += `<iframe src="${escapedSrc}" style="width:100%;height:100%;border:0;border-radius:20px;transform:translateZ(0);will-change:transform;" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen onload="document.getElementById('${loaderId}').style.display='none';"></iframe>`;
        }

        container.innerHTML = `<div style="position: relative; width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 20px; overflow: hidden; -webkit-overflow-scrolling: touch; transform: translateZ(0);">${embedHtml}</div>`;

        if (!this._applyMobileSecurity(container, rawInput)) {
            container.innerHTML = `<div style="position: relative; width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 20px; overflow: hidden; display: flex; align-items: center; justify-content: center; color: #fff; font-family: sans-serif;">Invalid or blocked stream URL</div>`;
            return;
        }

        // Attach hls.js if available for .m3u8 streams in non-native HLS browsers
        const videoEl = document.getElementById(videoId);
        if (videoEl && rawInput.includes('.m3u8')) {
            this.MobileSection._attachHlsEngine(videoEl, rawInput, {
                enableWorker: true,
                lowLatencyMode: false,
                maxBufferLength: 30,
                maxMaxBufferLength: 60
            });
        }

        this.MobileSection._bindLoaderLifecycle(container, videoEl, loaderId);
        this.MobileSection._enableTimelineHistoryCache(this, videoEl, rawInput, loaderId);
        this.MobileSection._smoothSegmentBoundaryTransition(this, videoEl, rawInput, loaderId);
        this.MobileSection._keepContinuousPlaybackWhileFetching(videoEl, loaderId);
        this._applyMobileTrafficPoliteness(containerId, container, rawInput, videoEl, loaderId);
        this._applyMobileSmoothPlayback(videoEl, rawInput, loaderId);
        this._applyWebSmoothPlayback(videoEl, rawInput, loaderId);
        this.MobileSection._warmVideoSegmentCache(this, videoEl, rawInput);
        this.MobileSection._bindEarlySegmentPrefetch(this, videoEl, rawInput, 120);
    }
};
