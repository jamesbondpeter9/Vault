class GitHubSync {
    static debounceTimer = null;
    static _cachedToken = null;

    static setToken(token) {
        const cleaned = typeof token === 'string' ? token.trim() : '';
        if (!cleaned) return;
        GitHubSync._cachedToken = cleaned;
        try {
            localStorage.setItem('github_token', cleaned);
            localStorage.setItem('github_pat', cleaned);
            sessionStorage.setItem('github_token', cleaned);
            sessionStorage.setItem('github_pat', cleaned);
        } catch (e) {
            // Handles private browsing storage restrictions
        }
    }

    static _resolveToken() {
        let token = null;
        if (typeof PortalConfig !== 'undefined' && typeof PortalConfig.getToken === 'function') {
            token = PortalConfig.getToken();
        }

        if (!token) {
            token = localStorage.getItem('github_token') ||
                    localStorage.getItem('github_pat') ||
                    localStorage.getItem('PAT') ||
                    localStorage.getItem('gh_token') ||
                    localStorage.getItem('portal_github_token') ||
                    sessionStorage.getItem('github_token') ||
                    sessionStorage.getItem('github_pat') ||
                    GitHubSync._cachedToken;
        }

        if (!token && typeof window !== 'undefined' && window.PORTAL_CONFIG && typeof window.PORTAL_CONFIG === 'object') {
            token = window.PORTAL_CONFIG.githubToken || window.PORTAL_CONFIG.GITHUB_TOKEN || window.PORTAL_CONFIG.token || null;
        }

        if (typeof token === 'string') {
            token = token.trim();
        }

        if (token) {
            this.setToken(token);
        }

        return token || null;
    }

    static _buildAuthHeader(token) {
        const cleaned = token.trim();
        if (cleaned.startsWith('github_pat_')) {
            return `Bearer ${cleaned}`;
        }
        return `token ${cleaned}`;
    }

    static _buildHeaders(token, includeJsonContentType = false) {
        const headers = {
            'Authorization': this._buildAuthHeader(token),
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28'
        };
        if (includeJsonContentType) {
            headers['Content-Type'] = 'application/json';
        }
        return headers;
    }

    static _normalizePath(filePath) {
        return String(filePath || 'Media/category.json').replace(/^\/+/, '');
    }

    static _resolveRepoConfig() {
        if (typeof PortalConfig === 'undefined' || !PortalConfig) {
            return null;
        }
        const owner = (PortalConfig.owner || '').trim();
        const repo = (PortalConfig.repo || '').trim();
        const branch = (PortalConfig.branch || 'main').trim();
        if (!owner || !repo) {
            return null;
        }
        return { owner, repo, branch };
    }

    static _encodeBase64Utf8(str) {
        const bytes = new TextEncoder().encode(str);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
    }

    static _decodeBase64Utf8(base64Str) {
        const clean = String(base64Str || '').replace(/\s+/g, '');
        const binary = atob(clean);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return new TextDecoder().decode(bytes);
    }

    static async _fetchFileSha(owner, repo, cleanPath, branch, token) {
        const branchQuery = branch ? `?ref=${encodeURIComponent(branch)}` : '';
        const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${cleanPath}${branchQuery}`;
        const getRes = await fetch(apiUrl, {
            headers: this._buildHeaders(token, false),
            cache: 'no-store'
        });
        if (!getRes.ok) {
            return null;
        }
        const getData = await getRes.json();
        return getData && typeof getData.sha === 'string' ? getData.sha : null;
    }

    static async saveFile(filePath, fileContent, commitMessage = null) {
        const repoCfg = this._resolveRepoConfig();
        if (!repoCfg) {
            console.warn('PortalConfig (owner/repo) is not properly defined. Skipping file save.');
            return false;
        }

        const token = this._resolveToken();
        if (!token) {
            console.warn('GitHub PAT token not found in localStorage. Please run GitHubSync.setToken("your_token").');
            return false;
        }

        const targetPath = this._normalizePath(filePath || 'Media/category.json');
        const contentStr = typeof fileContent === 'string'
            ? fileContent
            : JSON.stringify(fileContent, null, 2);
        const message = commitMessage || `Sync: Updated ${targetPath} via portal`;

        return await this.pushToGitHub(
            repoCfg.owner,
            repoCfg.repo,
            repoCfg.branch,
            token,
            targetPath,
            contentStr,
            message
        );
    }

    static async updateFile(filePath, fileContent, commitMessage = null) {
        return await this.saveFile(filePath, fileContent, commitMessage);
    }

    static async syncStreams(streamsList) {
        const repoCfg = this._resolveRepoConfig();
        if (!repoCfg) {
            console.warn('PortalConfig (owner/repo) is not properly defined. Skipping stream sync.');
            return false;
        }

        const token = this._resolveToken();
        if (!token) {
            console.warn('GitHub PAT token not found in localStorage. Please run GitHubSync.setToken("your_token").');
            return false;
        }

        let list = streamsList;
        if (!Array.isArray(list) && typeof StorageDB !== 'undefined' && typeof StorageDB.getStreams === 'function') {
            list = await StorageDB.getStreams() || [];
        }
        if (!Array.isArray(list)) {
            list = [];
        }

        const jsonContent = JSON.stringify({ streams: list }, null, 4);
        return await this.pushToGitHub(
            repoCfg.owner,
            repoCfg.repo,
            repoCfg.branch,
            token,
            'Media/videos.json',
            jsonContent,
            'Sync: Updated Media/videos.json via portal'
        );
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
        const repoCfg = this._resolveRepoConfig();
        if (!repoCfg) {
            console.warn('PortalConfig (owner/repo) is not properly defined. Skipping auto-sync.');
            return false;
        }

        const token = this._resolveToken();
        if (!token) {
            console.warn('GitHub PAT token not found in localStorage. Please run GitHubSync.setToken("your_token").');
            return false;
        }

        const { owner, repo, branch } = repoCfg;

        const pathname = window.location.pathname.toLowerCase();
        const href = window.location.href.toLowerCase();

        let jsonFilename = 'Media/videos.json';
        let dbData = {};

        // ==========================================
        // SECTION 0: CATEGORY SECTION (Media/category.json)
        // ==========================================
        if (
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

        if (jsonFilename === 'Model/Models.json' && Array.isArray(dbData)) {
            dbData = { models: dbData };
        }

        const jsonContent = JSON.stringify(dbData, null, 4);
        const jsonSynced = await this.pushToGitHub(owner, repo, branch, token, jsonFilename, jsonContent, `Sync: Updated ${jsonFilename} via portal`);

        return jsonSynced;
    }

    static async fetchRemoteJSON(owner, repo, filePath, token) {
        const resolvedToken = token || this._resolveToken();
        if (!resolvedToken) return null;
        const cleanPath = this._normalizePath(filePath);
        const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${cleanPath}`;
        const res = await fetch(apiUrl, {
            headers: this._buildHeaders(resolvedToken, false),
            cache: 'no-store'
        });
        if (!res.ok) return null;
        const data = await res.json();
        const decodedString = this._decodeBase64Utf8(data.content);
        return JSON.parse(decodedString);
    }

    static async pushToGitHub(owner, repo, branch, token, filePath, fileContent, commitMessage) {
        const activeToken = (token || this._resolveToken() || '').trim();
        if (!activeToken) {
            console.warn('GitHub PAT token missing during pushToGitHub.');
            return false;
        }

        const cleanPath = this._normalizePath(filePath);
        const targetBranch = (branch || 'main').trim();
        const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${cleanPath}`;
        const base64Content = this._encodeBase64Utf8(fileContent);

        const sendPut = async (shaValue) => {
            const payload = {
                message: commitMessage,
                content: base64Content,
                branch: targetBranch
            };
            if (shaValue) {
                payload.sha = shaValue;
            }
            return await fetch(apiUrl, {
                method: 'PUT',
                headers: this._buildHeaders(activeToken, true),
                body: JSON.stringify(payload)
            });
        };

        try {
            let sha = await this._fetchFileSha(owner, repo, cleanPath, targetBranch, activeToken);
            let putRes = await sendPut(sha);

            // If file existed or branch head moved between GET and PUT, refresh SHA and retry once
            if (putRes.status === 409 || putRes.status === 422) {
                sha = await this._fetchFileSha(owner, repo, cleanPath, targetBranch, activeToken);
                putRes = await sendPut(sha);
            }

            if (putRes.ok) {
                console.log(`Successfully synced ${cleanPath} to GitHub!`);
                return true;
            }

            let errMsg = `HTTP ${putRes.status}`;
            try {
                const errData = await putRes.json();
                if (errData && errData.message) {
                    errMsg = `${errData.message} (HTTP ${putRes.status})`;
                }
            } catch (_) {}
            console.error(`GitHub API commit error for ${cleanPath}:`, errMsg);
            return false;
        } catch (err) {
            console.error(`GitHub Sync Exception for ${cleanPath}:`, err);
            return false;
        }
    }
}
