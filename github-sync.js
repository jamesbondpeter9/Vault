class GitHubSync {
    static debounceTimer = null;
    static _cachedToken = null;

    static _cleanToken(raw) {
        if (!raw || typeof raw !== 'string') return null;
        const cleaned = raw.trim().replace(/^["']|["']$/g, '');
        return cleaned || null;
    }

    static _resolveToken() {
        let token = null;
        if (typeof PortalConfig !== 'undefined') {
            if (typeof PortalConfig.getToken === 'function') {
                token = this._cleanToken(PortalConfig.getToken());
            }
            if (!token) {
                token = this._cleanToken(
                    PortalConfig.token ||
                    PortalConfig.githubToken ||
                    PortalConfig.github_token ||
                    PortalConfig.pat ||
                    PortalConfig.PAT
                );
            }
        }

        if (!token) {
            try {
                token = this._cleanToken(
                    window.GITHUB_TOKEN ||
                    window.github_token ||
                    window.GITHUB_PAT ||
                    window.github_pat
                );
            } catch (e) {}
        }

        if (!token) {
            const storageKeys = [
                'github_token',
                'github_pat',
                'PAT',
                'pat',
                'gh_token',
                'video_portal_github_token',
                'portal_github_token'
            ];
            for (const key of storageKeys) {
                try {
                    const lsToken = this._cleanToken(localStorage.getItem(key));
                    if (lsToken) {
                        token = lsToken;
                        break;
                    }
                } catch (e) {}
                try {
                    const ssToken = this._cleanToken(sessionStorage.getItem(key));
                    if (ssToken) {
                        token = ssToken;
                        break;
                    }
                } catch (e) {}
            }
        }

        if (!token) {
            token = this._cleanToken(GitHubSync._cachedToken);
        }

        if (token) {
            GitHubSync._cachedToken = token;
            try {
                localStorage.setItem('github_token', token);
                sessionStorage.setItem('github_token', token);
            } catch (e) {
                // Handles private browsing storage restrictions
            }
        }

        return token;
    }

    static _getAuthSchemes(token) {
        const clean = this._cleanToken(token);
        if (!clean) return [];
        if (/^(token|bearer)\s+/i.test(clean)) {
            return [clean];
        }
        if (clean.startsWith('github_pat_')) {
            return [`Bearer ${clean}`, `token ${clean}`];
        }
        return [`token ${clean}`, `Bearer ${clean}`];
    }

    static async _fetchWithTokenFallback(url, token, options = {}) {
        const schemes = this._getAuthSchemes(token);
        let lastRes = null;

        for (let i = 0; i < schemes.length; i++) {
            const headers = Object.assign({}, options.headers || {}, {
                'Authorization': schemes[i]
            });
            const res = await fetch(url, Object.assign({}, options, { headers }));
            lastRes = res;
            if (res.status !== 401 || i === schemes.length - 1) {
                return res;
            }
        }

        return lastRes;
    }

    static async saveFile(filePath, fileContent, commitMessage = null) {
        if (typeof PortalConfig === 'undefined') {
            console.warn('PortalConfig is not defined. Skipping file save.');
            return false;
        }

        const token = this._resolveToken();
        if (!token) {
            console.warn('GitHub PAT token not found in localStorage. Please run setGitHubToken("your_token").');
            return false;
        }

        const targetPath = filePath || 'Media/category.json';
        const contentStr = typeof fileContent === 'string'
            ? fileContent
            : JSON.stringify(fileContent, null, 2);
        const message = commitMessage || `Sync: Updated ${targetPath} via portal`;

        return await this.pushToGitHub(
            PortalConfig.owner,
            PortalConfig.repo,
            PortalConfig.branch,
            token,
            targetPath,
            contentStr,
            message
        );
    }

    static async updateFile(filePath, fileContent, commitMessage = null) {
        return await this.saveFile(filePath, fileContent, commitMessage);
    }

    static async triggerAutoSync(immediate = false) {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = null;
        }

        if (immediate) {
            return await this._executeSync();
        }

        return new Promise((resolve) => {
            this.debounceTimer = setTimeout(async () => {
                const success = await this._executeSync();
                resolve(success);
            }, 2000);
        });
    }

    static async _executeSync() {
        if (typeof PortalConfig === 'undefined') {
            console.warn('PortalConfig is not defined. Skipping auto-sync.');
            return false;
        }

        // Bulletproof multi-layer token retrieval supporting all keys and memory cache
        const token = this._resolveToken();

        if (!token) {
            console.warn('GitHub PAT token not found in localStorage. Please run setGitHubToken("your_token").');
            return false;
        }

        const owner = PortalConfig.owner;
        const repo = PortalConfig.repo;
        const branch = PortalConfig.branch;

        const pathname = window.location.pathname.toLowerCase();
        const href = window.location.href.toLowerCase();
        
        let jsonFilename = 'Media/videos.json';
        let dbData = {};

        // ==========================================
        // SECTION MEDIABOOK: MEDIABOOK SECTION (Media/mediabook.json)
        // ==========================================
        if (
            pathname.includes('/media/mediabook.html') ||
            pathname.endsWith('/mediabook.html') ||
            href.includes('/media/mediabook.html') ||
            href.includes('mediabook.html')
        ) {
            jsonFilename = 'Media/mediabook.json';
            dbData = { trailers: [] };
            const readMediabookStorage = (key) => {
                try {
                    const raw = localStorage.getItem(key);
                    if (!raw) return [];
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) return parsed;
                    if (parsed && Array.isArray(parsed.trailers)) return parsed.trailers;
                    if (parsed && Array.isArray(parsed.items)) return parsed.items;
                    return [];
                } catch (e) {
                    return [];
                }
            };
            const overrideTrailers = readMediabookStorage('video_portal_mediabook_overrides_v1');
            const cachedTrailers = readMediabookStorage('video_portal_mediabook_cache_v1');
            dbData.trailers = overrideTrailers.length > 0 ? overrideTrailers : cachedTrailers;
        }
        // ==========================================
        // SECTION 0: CATEGORY SECTION (Media/category.json)
        // ==========================================
        else if (
            pathname.includes('/media/category.html') ||
            pathname.endsWith('/category.html') ||
            href.includes('/media/category.html') ||
            href.includes('category.html')
        ) {
            jsonFilename = 'Media/category.json';
            dbData = { studio: [] };
            try {
                const cachedRaw = localStorage.getItem('video_portal_category_json_cache');
                if (cachedRaw) {
                    const parsedCache = JSON.parse(cachedRaw);
                    if (parsedCache && Array.isArray(parsedCache.studio)) {
                        dbData = { studio: parsedCache.studio };
                    }
                }
            } catch (e) {}

            if ((!dbData.studio || dbData.studio.length === 0)) {
                try {
                    const rawItems = localStorage.getItem('video_portal_category_items');
                    if (rawItems) {
                        const parsedItems = JSON.parse(rawItems);
                        if (Array.isArray(parsedItems)) {
                            dbData.studio = parsedItems.map((item, idx) => ({
                                id: item.id || `studio_${idx}`,
                                title: item.title || '',
                                thumbnail: item.thumbnail || '',
                                createdAt: item.createdAt || idx + 1,
                                subhead: Array.isArray(item.subhead) ? item.subhead : []
                            }));
                        }
                    }
                } catch (e) {}
            }
        }
        // ==========================================
        // SECTION 1: MODEL SECTION (Model/)
        // Added explicit check for ModelStorageDB and model paths
        // ==========================================
        else if (
            pathname.includes('/model/') || 
            pathname.includes('models.html') || 
            pathname.includes('vault.html') || 
            href.includes('/model/') ||
            typeof ModelStorageDB !== 'undefined'
        ) {
            jsonFilename = 'Model/Models.json';
            dbData = { models: [] };
            if (typeof ModelStorageDB !== 'undefined' && typeof ModelStorageDB.getModels === 'function') {
                dbData.models = await ModelStorageDB.getModels() || [];
            }
        } 
        // ==========================================
        // SECTION 2: IMAGE SECTION (Image/)
        // ==========================================
        else if (pathname.includes('/image/') || pathname.includes('photostream') || pathname.includes('album') || pathname.includes('view.html')) {
            jsonFilename = 'Image/images.json';
            dbData = { models: [], photostreams: [], folders: [] };
            if (typeof ImageStorageDB !== 'undefined') {
                dbData.models = typeof ImageStorageDB.getModels === 'function' ? await ImageStorageDB.getModels() || [] : [];
                dbData.photostreams = typeof ImageStorageDB.getPhotoStreams === 'function' ? await ImageStorageDB.getPhotoStreams() || [] : [];
                dbData.folders = typeof ImageStorageDB.getFolders === 'function' ? await ImageStorageDB.getFolders() || [] : [];
            }
        } 
        // ==========================================
        // SECTION 3: MEDIA SECTION (Media/)
        // ==========================================
        else {
            jsonFilename = 'Media/videos.json';
            dbData = { streams: [] };
            if (typeof StorageDB !== 'undefined') {
                dbData.streams = typeof StorageDB.getStreams === 'function' ? await StorageDB.getStreams() || [] : [];
            }
        }

        // Ensure model payload matches exact { "models": [...] } structure required by Models.json
        if (jsonFilename === 'Model/Models.json' && Array.isArray(dbData)) {
            dbData = { models: dbData };
        }

        const jsonContent = JSON.stringify(dbData, null, 4);
        const jsonSynced = await this.pushToGitHub(owner, repo, branch, token, jsonFilename, jsonContent, `Sync: Updated ${jsonFilename} via portal`);

        return jsonSynced;
    }

    static async fetchRemoteJSON(owner, repo, filePath, token) {
        const resolvedToken = token || this._resolveToken();
        const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`;
        const res = await this._fetchWithTokenFallback(apiUrl, resolvedToken);
        if (!res || !res.ok) return null;
        const data = await res.json();
        const decodedString = decodeURIComponent(escape(atob(data.content)));
        return JSON.parse(decodedString);
    }

    static async _getCurrentFileSha(apiUrl, token, branch) {
        const query = branch ? `?ref=${encodeURIComponent(branch)}` : '';
        const getRes = await this._fetchWithTokenFallback(`${apiUrl}${query}`, token);
        if (getRes && getRes.ok) {
            const getData = await getRes.json();
            return getData.sha || null;
        }
        return null;
    }

    static async pushToGitHub(owner, repo, branch, token, filePath, fileContent, commitMessage) {
        const resolvedToken = token || this._resolveToken();
        const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`;

        try {
            let sha = await this._getCurrentFileSha(apiUrl, resolvedToken, branch);
            const base64Content = btoa(unescape(encodeURIComponent(fileContent)));

            let putRes = await this._fetchWithTokenFallback(apiUrl, resolvedToken, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    message: commitMessage,
                    content: base64Content,
                    sha: sha,
                    branch: branch
                })
            });

            if (putRes && (putRes.status === 409 || putRes.status === 422)) {
                sha = await this._getCurrentFileSha(apiUrl, resolvedToken, branch);
                putRes = await this._fetchWithTokenFallback(apiUrl, resolvedToken, {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        message: commitMessage,
                        content: base64Content,
                        sha: sha,
                        branch: branch
                    })
                });
            }

            if (putRes && putRes.ok) {
                console.log(`Successfully synced ${filePath} to GitHub!`);
                return true;
            } else {
                const errData = putRes ? await putRes.json().catch(() => ({})) : {};
                console.error(`GitHub API commit error for ${filePath}:`, errData.message || (putRes && putRes.status));
                return false;
            }
        } catch (err) {
            console.error(`GitHub Sync Exception for ${filePath}:`, err);
            return false;
        }
    }
}
