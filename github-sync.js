<!DOCTYPE html>
<html lang="en">
<head>
    <!-- Mobile Browser Restriction Guard (Blocks Mobile, Allows Desktop/Web) -->
    <script>
        (function() {
            const ua = navigator.userAgent || navigator.vendor || window.opera;
            // Check for common mobile/tablet user agent tokens
            const isMobile = /android|iphone|ipad|ipod|blackberry|iemobile|opera mini|mobile/i.test(ua.toLowerCase());
            // Additional check for touch capability / screen width as a fallback
            const isSmallScreen = window.innerWidth <= 800 || (navigator.maxTouchPoints && navigator.maxTouchPoints > 0);
            
            if (isMobile || isSmallScreen) {
                // Instantly replace the document content with a strict block message for mobile browsers
                document.documentElement.innerHTML = `
                    <head>
                        <title>Access Restricted</title>
                        <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;700;850&display=swap" rel="stylesheet">
                        <style>
                            body {
                                background: #050505;
                                color: #ffffff;
                                font-family: 'Montserrat', sans-serif;
                                display: flex;
                                align-items: center;
                                justify-content: center;
                                height: 100vh;
                                margin: 0;
                                text-align: center;
                                padding: 20px;
                            }
                            .blocked-container {
                                background: #111111;
                                border: 1px solid #333333;
                                border-radius: 16px;
                                padding: 40px;
                                max-width: 450px;
                                width: 100%;
                            }
                            h1 {
                                font-size: 1.5rem;
                                font-weight: 850;
                                margin-bottom: 12px;
                                color: #ff4d4d;
                            }
                            p {
                                color: #a0a0a0;
                                font-size: 0.9rem;
                                line-height: 1.5;
                            }
                        </style>
                    </head>
                    <body>
                        <div class="blocked-container">
                            <h1>Access Restricted</h1>
                            <p>This portal page is restricted and cannot be opened on mobile browsers. Please open this link on a desktop or web browser to proceed.</p>
                        </div>
                    </body>
                `;
                // Throw an error or halt execution to prevent further script loading
                throw new Error("Mobile access blocked by browser restriction guard.");
            }
        })();
    </script>

    <!-- Authentication Guard -->
    <script>
        if (sessionStorage.getItem('portal_authenticated') !== 'true') {
            alert('Access Denied: Please log in first.');
            window.location.href = '../login.html';
        }
    </script>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Add Stream - Portal</title>
    <link rel="stylesheet" href="../style.css">
    <style>
        .nav-bar-compact {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 2px;
            margin-bottom: 24px;
            max-width: 1650px;
            margin-left: auto;
            margin-right: auto;
        }

        .mondrian-nav-box {
            height: 52px !important;
            font-size: 0.85rem !important;
            border-radius: 12px !important;
            display: flex;
            align-items: center;
            justify-content: center;
            background: transparent;
            color: #fff;
            border: 1px solid var(--card-border);
            text-decoration: none;
            box-sizing: border-box;
            font-family: 'Plus Jakarta Sans', sans-serif;
            font-weight: 700;
            transition: all 0.2s ease;
        }
        .mondrian-nav-box:hover {
            background: #fff;
            color: #000;
            border-color: #fff;
        }

        .stream-layout-container {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 2px;
            align-items: stretch;
            max-width: 1650px;
            margin-left: auto;
            margin-right: auto;
        }

        .control-panel {
            height: 100%;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            box-sizing: border-box;
        }

        .preview-wrapper {
            height: 100%;
            display: flex;
        }

        .live-thumb-preview-box {
            width: 100%;
            height: 100%;
            min-height: 480px;
            display: flex;
            align-items: center;
            justify-content: center;
            box-sizing: border-box;
        }

        .tag-section-wrapper {
            margin-bottom: 16px;
        }

        .tag-section-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 10px;
            margin-bottom: 6px;
        }

        .tag-section-header-left {
            display: inline-flex;
            align-items: center;
            gap: 10px;
            flex-wrap: wrap;
        }

        .tag-model-search-input {
            width: 180px;
            padding: 4px 10px;
            border-radius: 8px;
            border: 1px solid var(--card-border);
            background: rgba(0, 0, 0, 0.5);
            color: #fff;
            font-size: 0.78rem;
            font-weight: 600;
            outline: none;
            box-sizing: border-box;
        }

        .tag-model-search-input::placeholder {
            color: var(--text-muted);
        }

        .tag-section-title {
            font-size: 0.85rem;
            font-weight: 600;
            color: var(--text-muted);
        }

        .az-bar {
            display: flex;
            gap: 4px;
            overflow-x: auto;
            padding: 4px 0;
            margin-bottom: 8px;
            scrollbar-width: none;
        }
        .az-bar::-webkit-scrollbar {
            display: none;
        }

        .az-letter {
            font-size: 0.75rem;
            font-weight: 700;
            color: var(--text-muted);
            padding: 3px 8px;
            border-radius: 6px;
            cursor: pointer;
            background: rgba(255, 255, 255, 0.05);
            transition: all 0.2s ease;
            user-select: none;
            flex-shrink: 0;
            border: 1px solid rgba(255, 255, 255, 0.05);
        }

        .az-letter:hover {
            background: rgba(255, 255, 255, 0.2);
            color: #fff;
        }

        .az-letter.active {
            background: #fff;
            color: #000;
            border-color: #fff;
        }

        .az-letter.disabled {
            opacity: 0.2;
            cursor: default;
            pointer-events: none;
        }

        .tags-container {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
            max-height: 120px;
            overflow-y: auto;
            padding: 8px;
            background: rgba(0,0,0,0.5);
            border: 1px solid var(--card-border);
            border-radius: 12px;
            scroll-behavior: smooth;
            scrollbar-width: thin;
            scrollbar-color: var(--text-muted) rgba(0,0,0,0.3);
        }

        .tags-container::-webkit-scrollbar {
            width: 6px;
        }

        .tags-container::-webkit-scrollbar-track {
            background: rgba(0,0,0,0.3);
            border-radius: 6px;
        }

        .tags-container::-webkit-scrollbar-thumb {
            background: var(--text-muted);
            border-radius: 6px;
        }

        .tag-pill {
            background: rgba(255, 255, 255, 0.1);
            border: 1px solid var(--card-border);
            color: var(--text-muted);
            padding: 6px 12px;
            border-radius: 20px;
            font-size: 0.8rem;
            font-weight: 700;
            cursor: pointer;
            transition: all 0.2s ease;
        }

        .tag-pill.selected {
            background: #fff;
            color: #000;
            border-color: #fff;
        }

        .fixed-studio-tags-row {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
            margin-bottom: 8px;
        }

        @media (max-width: 900px) {
            .stream-layout-container {
                grid-template-columns: 1fr;
            }
        }
    </style>
</head>
<body>
    <div class="site-container">
        <div class="nav-bar-compact">
            <a href="../index.html" class="mondrian-nav-card"><div class="mondrian-nav-box">Home</div></a>
            <a href="../models.html" class="mondrian-nav-card"><div class="mondrian-nav-box">Models</div></a>
        </div>

        <div class="stream-layout-container">
            <div class="control-panel">
                <div>
                    <h2 style="font-size: 1.25rem; font-weight: 800; margin-bottom: 20px;">Add New Stream</h2>
                    <form id="streamForm">
                        <div style="margin-bottom: 16px;">
                            <label style="display:block; font-size:0.85rem; font-weight:600; color:var(--text-muted); margin-bottom:6px;">Stream Title</label>
                            <input type="text" id="streamTitle" required placeholder="Enter stream title">
                        </div>
                        <div style="margin-bottom: 16px;">
                            <label style="display:block; font-size:0.85rem; font-weight:600; color:var(--text-muted); margin-bottom:6px;">Stream URL</label>
                            <input type="text" id="streamUrl" required placeholder="https://www.youtube.com/watch?v=...">
                        </div>
                        <div style="margin-bottom: 16px;">
                            <label style="display:block; font-size:0.85rem; font-weight:600; color:var(--text-muted); margin-bottom:6px;">Thumbnail URL (Optional)</label>
                            <input type="text" id="streamThumbnail" placeholder="Leave blank for auto YouTube thumb">
                        </div>
                        <div style="margin-bottom: 16px;">
                            <label style="display:block; font-size:0.85rem; font-weight:600; color:var(--text-muted); margin-bottom:6px;">MediaBook Trailer URL (Optional)</label>
                            <input type="text" id="mediabookTrailerUrl" placeholder="Enter short video or trailer URL for hover preview">
                        </div>

                        <div class="tag-section-wrapper">
                            <div class="tag-section-header">
                                <div class="tag-section-header-left">
                                    <span class="tag-section-title">Tag Studio</span>
                                    <input type="text" id="studioTagSearchInput" class="tag-model-search-input" placeholder="Search studio..." oninput="handleStudioTagSearch(this.value)">
                                </div>
                            </div>
                            <div class="fixed-studio-tags-row" id="fixedStudioTagsRow">
                                <div class="tag-pill" data-fixed-studio="Movie" onclick="toggleFixedStudioTag('Movie', this)">Movie</div>
                                <div class="tag-pill" data-fixed-studio="Video" onclick="toggleFixedStudioTag('Video', this)">Video</div>
                            </div>
                            <div class="az-bar" id="studioAZBar"></div>
                            <div class="tags-container" id="studioTagsList">
                                <span style="color: var(--text-muted); font-size: 0.8rem; padding: 4px;">No studios in category</span>
                            </div>
                        </div>

                        <div class="tag-section-wrapper">
                            <div class="tag-section-header">
                                <div class="tag-section-header-left">
                                    <span class="tag-section-title">MediaBook</span>
                                    <input type="text" id="mediabookTagSearchInput" class="tag-model-search-input" placeholder="Search mediabook..." oninput="handleMediabookTagSearch(this.value)">
                                </div>
                            </div>
                            <div class="az-bar" id="mediabookAZBar"></div>
                            <div class="tags-container" id="mediabookTagsList">
                                <span style="color: var(--text-muted); font-size: 0.8rem; padding: 4px;">No entries in mediabook</span>
                            </div>
                        </div>

                        <div class="tag-section-wrapper">
                            <div class="tag-section-header">
                                <div class="tag-section-header-left">
                                    <span class="tag-section-title">Tag Models</span>
                                    <input type="text" id="modelTagSearchInput" class="tag-model-search-input" placeholder="Search models..." oninput="handleModelTagSearch(this.value)">
                                </div>
                            </div>
                            <div class="az-bar" id="modelAZBar"></div>
                            <div class="tags-container" id="modelTagsList">
                                <span style="color: var(--text-muted); font-size: 0.8rem; padding: 4px;">No models in directory</span>
                            </div>
                        </div>

                        <button type="submit" id="saveStreamBtn" class="btn-primary" style="width: 100%; margin-top: 10px;">Save Stream</button>
                    </form>
                </div>
            </div>
            <div class="preview-wrapper">
                <div class="live-thumb-preview-box" id="previewContainer">
                    <span style="color: var(--text-muted);">Thumbnail Preview</span>
                </div>
            </div>
        </div>
    </div>

    <!-- Corrected prefixes: config.js & github-sync.js in root (../), storage.js in Media/ (./) -->
    <script src="../config.js"></script>
    <script src="storage.js"></script>
    <script src="../github-sync.js"></script>
    <script>
        let selectedModels = [];
        let modelLetterFilter = 'ALL';
        let modelSearchQuery = '';
        let studioItems = [];
        let activeHeadStudio = null;
        let selectedStudios = [];
        let studioLetterFilter = 'ALL';
        let studioSearchQuery = '';
        let mediabookItems = [];
        let selectedMediabook = [];
        let mediabookLetterFilter = 'ALL';
        let mediabookSearchQuery = '';

        function syncFixedStudioTagsUI() {
            document.querySelectorAll('#fixedStudioTagsRow .tag-pill[data-fixed-studio]').forEach(el => {
                const tagName = el.getAttribute('data-fixed-studio');
                el.classList.toggle('selected', selectedStudios.includes(tagName));
            });
        }

        function toggleFixedStudioTag(tagName) {
            if (selectedStudios.includes(tagName)) {
                selectedStudios = selectedStudios.filter(s => s !== tagName);
            } else {
                selectedStudios.push(tagName);
            }
            syncFixedStudioTagsUI();
        }

        function handleStudioTagSearch(query) {
            studioSearchQuery = (query || '').trim().toLowerCase();
            renderStudioTags();
        }

        function handleMediabookTagSearch(query) {
            mediabookSearchQuery = (query || '').trim().toLowerCase();
            renderMediabookTags();
        }

        function handleModelTagSearch(query) {
            modelSearchQuery = (query || '').trim().toLowerCase();
            renderModelTags();
        }

        function buildAZBar(barContainerId, itemsList, currentFilter, onSelectLetter) {
            const azBar = document.getElementById(barContainerId);
            if (!azBar) return;
            azBar.innerHTML = '';

            const availableLetters = new Set(
                itemsList.map(item => {
                    const name = typeof item === 'string' ? item : (item.name || item.title);
                    return name ? name.trim().charAt(0).toUpperCase() : '';
                })
            );

            const allBtn = document.createElement('span');
            allBtn.className = `az-letter ${currentFilter === 'ALL' ? 'active' : ''}`;
            allBtn.textContent = 'ALL';
            allBtn.onclick = () => onSelectLetter('ALL');
            azBar.appendChild(allBtn);

            const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
            alphabet.forEach(letter => {
                const span = document.createElement('span');
                span.className = 'az-letter';
                span.textContent = letter;

                if (currentFilter === letter) {
                    span.classList.add('active');
                }

                if (!availableLetters.has(letter)) {
                    span.classList.add('disabled');
                } else {
                    span.onclick = () => onSelectLetter(letter);
                }
                azBar.appendChild(span);
            });
        }

        async function loadMediabookFromJson() {
            const collected = [];
            const seenKeys = new Set();

            const extractFromMediabookPayload = (rawData) => {
                const list = Array.isArray(rawData)
                    ? rawData
                    : (rawData && Array.isArray(rawData.trailers)
                        ? rawData.trailers
                        : (rawData && Array.isArray(rawData.items) ? rawData.items : []));

                list.forEach((item, idx) => {
                    if (!item || typeof item !== 'object') return;
                    if (item.enabled === false) return;
                    const label = String(item.title || item.name || item.id || `Trailer #${idx + 1}`).trim();
                    const trailerUrl = String(item.trailerUrl || item.previewUrl || item.videoUrl || item.url || '').trim();
                    if (!label && !trailerUrl) return;
                    const displayName = label || trailerUrl;
                    const key = displayName.toLowerCase();
                    if (!seenKeys.has(key)) {
                        seenKeys.add(key);
                        collected.push({
                            name: displayName,
                            title: displayName,
                            trailerUrl,
                            thumbnail: String(item.thumbnail || item.poster || '').trim()
                        });
                    }
                });
            };

            const candidates = [];
            const pathname = window.location.pathname || '';
            const lowerPath = pathname.toLowerCase();
            const mediaIdx = lowerPath.indexOf('/media/');
            if (mediaIdx !== -1) {
                const prefix = pathname.slice(0, mediaIdx + '/Media'.length);
                candidates.push(`${prefix}/mediabook.json`);
                candidates.push(`${prefix.replace('/Media', '/media')}/mediabook.json`);
            }
            candidates.push('/Media/mediabook.json');
            candidates.push('./mediabook.json');

            for (const jsonUrl of Array.from(new Set(candidates))) {
                try {
                    const response = await fetch(`${jsonUrl}?t=${Date.now()}`, { cache: 'no-store' });
                    if (response && response.ok) {
                        const parsed = await response.json();
                        extractFromMediabookPayload(parsed);
                        if (collected.length > 0) {
                            break;
                        }
                    }
                } catch (e) {}
            }

            if (collected.length === 0) {
                ['video_portal_mediabook_cache_v1', 'video_portal_mediabook_overrides_v1'].forEach(key => {
                    try {
                        const raw = localStorage.getItem(key);
                        if (raw) {
                            extractFromMediabookPayload(JSON.parse(raw));
                        }
                    } catch (e) {}
                });
            }

            mediabookItems = collected;
            renderMediabookTags();
        }

        function renderMediabookTags() {
            const container = document.getElementById('mediabookTagsList');
            const azBar = document.getElementById('mediabookAZBar');
            if (!container || !azBar) return;

            if (!mediabookItems || mediabookItems.length === 0) {
                container.innerHTML = `<span style="color: var(--text-muted); font-size: 0.8rem; padding: 4px;">No entries in mediabook</span>`;
                azBar.innerHTML = '';
                return;
            }

            const sortedItems = mediabookItems.slice().sort((a, b) => a.name.localeCompare(b.name));

            buildAZBar('mediabookAZBar', sortedItems, mediabookLetterFilter, (selectedLetter) => {
                mediabookLetterFilter = selectedLetter;
                renderMediabookTags();
            });

            let filteredItems = sortedItems;
            if (mediabookLetterFilter !== 'ALL') {
                filteredItems = filteredItems.filter(item => item.name.trim().charAt(0).toUpperCase() === mediabookLetterFilter);
            }
            if (mediabookSearchQuery) {
                filteredItems = filteredItems.filter(item =>
                    (item.name && item.name.toLowerCase().includes(mediabookSearchQuery)) ||
                    (item.trailerUrl && item.trailerUrl.toLowerCase().includes(mediabookSearchQuery))
                );
            }

            container.innerHTML = '';

            if (filteredItems.length === 0) {
                const emptyMsg = mediabookSearchQuery
                    ? `No mediabook entries matching '${mediabookSearchQuery}'`
                    : `No mediabook entries starting with '${mediabookLetterFilter}'`;
                container.innerHTML = `<span style="color: var(--text-muted); font-size: 0.8rem; padding: 4px;">${emptyMsg}</span>`;
                return;
            }

            filteredItems.forEach(item => {
                const tag = document.createElement('div');
                const isSelected = selectedMediabook.includes(item.name);
                tag.className = `tag-pill ${isSelected ? 'selected' : ''}`;
                tag.textContent = item.name;
                if (item.trailerUrl) {
                    tag.title = item.trailerUrl;
                }

                tag.onclick = () => {
                    if (selectedMediabook.includes(item.name)) {
                        selectedMediabook = selectedMediabook.filter(m => m !== item.name);
                        selectedStudios = selectedStudios.filter(s => s !== item.name);
                    } else {
                        selectedMediabook.push(item.name);
                        if (!selectedStudios.includes(item.name)) {
                            selectedStudios.push(item.name);
                        }
                        const trailerInputEl = document.getElementById('mediabookTrailerUrl');
                        if (trailerInputEl && item.trailerUrl && !trailerInputEl.value.trim()) {
                            trailerInputEl.value = item.trailerUrl;
                        }
                    }
                    syncFixedStudioTagsUI();
                    renderStudioTags();
                    renderMediabookTags();
                };
                container.appendChild(tag);
            });
        }

        async function loadStudioTagsFromCategoryJson() {
            const collectedHeads = [];
            const seenHeadKeys = new Set();

            const extractFromPayload = (rawData) => {
                if (!rawData || !Array.isArray(rawData.studio)) return;
                rawData.studio.forEach(entry => {
                    if (!entry || typeof entry !== 'object') return;
                    const headTitle = typeof entry.title === 'string' ? entry.title.trim() : '';
                    const subheads = [];
                    const seenSubKeys = new Set();

                    if (Array.isArray(entry.subhead)) {
                        entry.subhead.forEach(sub => {
                            if (sub && typeof sub === 'object' && typeof sub.title === 'string') {
                                const subTitle = sub.title.trim();
                                if (subTitle) {
                                    const subKey = subTitle.toLowerCase();
                                    if (!seenSubKeys.has(subKey)) {
                                        seenSubKeys.add(subKey);
                                        subheads.push(subTitle);
                                    }
                                }
                            }
                        });
                    }

                    if (headTitle) {
                        const headKey = headTitle.toLowerCase();
                        if (!seenHeadKeys.has(headKey)) {
                            seenHeadKeys.add(headKey);
                            collectedHeads.push({ name: headTitle, subheads });
                        } else {
                            const existingHead = collectedHeads.find(h => h.name.toLowerCase() === headKey);
                            if (existingHead) {
                                subheads.forEach(subTitle => {
                                    const subKey = subTitle.toLowerCase();
                                    if (!existingHead.subheads.some(s => s.toLowerCase() === subKey)) {
                                        existingHead.subheads.push(subTitle);
                                    }
                                });
                            }
                        }
                    }
                });
            };

            const candidates = [];
            const pathname = window.location.pathname || '';
            const lowerPath = pathname.toLowerCase();
            const mediaIdx = lowerPath.indexOf('/media/');
            if (mediaIdx !== -1) {
                const prefix = pathname.slice(0, mediaIdx + '/Media'.length);
                candidates.push(`${prefix}/category.json`);
            }
            candidates.push('/Media/category.json');
            candidates.push('./category.json');

            for (const jsonUrl of Array.from(new Set(candidates))) {
                try {
                    const response = await fetch(`${jsonUrl}?t=${Date.now()}`, { cache: 'no-store' });
                    if (response && response.ok) {
                        const parsed = await response.json();
                        extractFromPayload(parsed);
                        if (collectedHeads.length > 0) {
                            break;
                        }
                    }
                } catch (e) {}
            }

            if (collectedHeads.length === 0) {
                try {
                    const cachedRaw = localStorage.getItem('video_portal_category_json_cache');
                    if (cachedRaw) {
                        extractFromPayload(JSON.parse(cachedRaw));
                    }
                } catch (e) {}
            }

            studioItems = collectedHeads;
            activeHeadStudio = null;
            renderStudioTags();
        }

        function renderStudioTags() {
            syncFixedStudioTagsUI();
            const container = document.getElementById('studioTagsList');
            const azBar = document.getElementById('studioAZBar');
            if (!container || !azBar) return;

            if (!studioItems || studioItems.length === 0) {
                container.innerHTML = `<span style="color: var(--text-muted); font-size: 0.8rem; padding: 4px;">No studios in category</span>`;
                azBar.innerHTML = '';
                return;
            }

            const currentHeadObj = activeHeadStudio
                ? studioItems.find(h => h.name.toLowerCase() === activeHeadStudio.toLowerCase())
                : null;

            if (activeHeadStudio && !currentHeadObj) {
                activeHeadStudio = null;
            }

            const activeHead = activeHeadStudio
                ? studioItems.find(h => h.name.toLowerCase() === activeHeadStudio.toLowerCase())
                : null;

            const displayItems = activeHead
                ? (activeHead.subheads || []).map(subName => ({ name: subName, isSubhead: true, hasSubheads: false }))
                : studioItems.map(head => ({
                    name: head.name,
                    isSubhead: false,
                    hasSubheads: Array.isArray(head.subheads) && head.subheads.length > 0,
                    headObj: head
                }));

            const sortedItems = displayItems.slice().sort((a, b) => a.name.localeCompare(b.name));

            buildAZBar('studioAZBar', sortedItems, studioLetterFilter, (selectedLetter) => {
                studioLetterFilter = selectedLetter;
                renderStudioTags();
            });

            let filteredItems = sortedItems;
            if (studioLetterFilter !== 'ALL') {
                filteredItems = filteredItems.filter(s => s.name.trim().charAt(0).toUpperCase() === studioLetterFilter);
            }
            if (studioSearchQuery) {
                filteredItems = filteredItems.filter(s => s.name && s.name.toLowerCase().includes(studioSearchQuery));
            }

            container.innerHTML = '';

            if (activeHead) {
                const backTag = document.createElement('div');
                backTag.className = 'tag-pill';
                backTag.textContent = `← ${activeHead.name}`;
                backTag.onclick = () => {
                    activeHeadStudio = null;
                    studioLetterFilter = 'ALL';
                    renderStudioTags();
                };
                container.appendChild(backTag);
            }

            if (filteredItems.length === 0) {
                const emptyMsg = activeHead
                    ? (studioSearchQuery
                        ? `No subheads matching '${studioSearchQuery}' under ${activeHead.name}`
                        : `No subheads under ${activeHead.name}`)
                    : (studioSearchQuery
                        ? `No studios matching '${studioSearchQuery}'`
                        : `No studios starting with '${studioLetterFilter}'`);
                container.innerHTML += `<span style="color: var(--text-muted); font-size: 0.8rem; padding: 4px;">${emptyMsg}</span>`;
                return;
            }

            filteredItems.forEach(item => {
                const tag = document.createElement('div');
                tag.className = `tag-pill ${selectedStudios.includes(item.name) ? 'selected' : ''}`;
                tag.textContent = item.name;

                tag.onclick = () => {
                    if (!item.isSubhead && item.hasSubheads) {
                        if (!selectedStudios.includes(item.name)) {
                            selectedStudios.push(item.name);
                        }
                        activeHeadStudio = item.name;
                        studioLetterFilter = 'ALL';
                        renderStudioTags();
                    } else {
                        if (selectedStudios.includes(item.name)) {
                            selectedStudios = selectedStudios.filter(s => s !== item.name);
                        } else {
                            selectedStudios.push(item.name);
                        }
                        renderStudioTags();
                    }
                };
                container.appendChild(tag);
            });
        }

        async function saveMediabookTrailerEntry({ title, streamUrl, thumbnail, trailerUrl }) {
            const cleanTrailer = String(trailerUrl || '').trim();
            if (!cleanTrailer) return;

            const cacheKey = 'video_portal_mediabook_cache_v1';
            const overrideKey = 'video_portal_mediabook_overrides_v1';

            const readList = (key) => {
                try {
                    const raw = localStorage.getItem(key);
                    if (!raw) return [];
                    const parsed = JSON.parse(raw);
                    return Array.isArray(parsed) ? parsed : (Array.isArray(parsed.trailers) ? parsed.trailers : []);
                } catch (e) {
                    return [];
                }
            };

            let currentList = readList(overrideKey);
            if (currentList.length === 0) {
                currentList = readList(cacheKey);
            }

            const newEntry = {
                id: 'mb_' + Date.now(),
                title: String(title || '').trim(),
                streamUrl: String(streamUrl || '').trim(),
                thumbnail: String(thumbnail || '').trim(),
                trailerUrl: cleanTrailer,
                startTime: 0,
                enabled: true
            };

            const filtered = currentList.filter(item => {
                if (!item) return false;
                const sameTitle = newEntry.title && String(item.title || '').trim().toLowerCase() === newEntry.title.toLowerCase();
                const sameThumb = newEntry.thumbnail && String(item.thumbnail || '').trim().toLowerCase() === newEntry.thumbnail.toLowerCase();
                return !sameTitle && !sameThumb;
            });

            filtered.push(newEntry);

            try {
                localStorage.setItem(overrideKey, JSON.stringify({ trailers: filtered }));
                localStorage.setItem(cacheKey, JSON.stringify({ trailers: filtered }));
            } catch (e) {}

            const jsonText = JSON.stringify({ trailers: filtered }, null, 2);
            if (typeof GitHubSync !== 'undefined' && typeof GitHubSync.saveFile === 'function') {
                Promise.resolve(GitHubSync.saveFile('Media/mediabook.json', jsonText, 'Update Media/mediabook.json trailer entry')).catch(() => {});
            } else if (typeof GitHubSync !== 'undefined' && typeof GitHubSync.updateFile === 'function') {
                Promise.resolve(GitHubSync.updateFile('Media/mediabook.json', jsonText, 'Update Media/mediabook.json trailer entry')).catch(() => {});
            }

            if (window.MediaBookHoverEngine && typeof window.MediaBookHoverEngine.reload === 'function') {
                window.MediaBookHoverEngine.reload();
            }
        }

        document.addEventListener('DOMContentLoaded', async () => {
            await StorageDB.initDB();
            await loadStudioTagsFromCategoryJson();
            await loadMediabookFromJson();
            renderModelTags();

            const urlInput = document.getElementById('streamUrl');
            const thumbInput = document.getElementById('streamThumbnail');
            const trailerInput = document.getElementById('mediabookTrailerUrl');
            const previewContainer = document.getElementById('previewContainer');

            function updateThumbPreview() {
                let url = urlInput.value.trim();
                let thumb = thumbInput.value.trim();
                
                if (!thumb && url && (url.includes('youtube.com') || url.includes('youtu.be'))) {
                    let ytId = '';
                    if (url.includes('embed/')) ytId = url.split('embed/')[1].split('?')[0];
                    else if (url.includes('watch?v=')) ytId = url.split('watch?v=')[1].split('&')[0];
                    else if (url.includes('youtu.be/')) ytId = url.split('youtu.be/')[1].split('?')[0];
                    if (ytId) thumb = `https://img.youtube.com/vi/${ytId}/maxresdefault.jpg`;
                }

                if (thumb) {
                    previewContainer.innerHTML = `<img src="${thumb}" alt="Preview" style="width:100%;height:100%;max-height:100%;object-fit:cover;border-radius:20px;background:#000;">`;
                } else {
                    previewContainer.innerHTML = `<span style="color: var(--text-muted);">Thumbnail Preview</span>`;
                }
            }

            urlInput.addEventListener('input', updateThumbPreview);
            thumbInput.addEventListener('input', updateThumbPreview);

            document.getElementById('streamForm').addEventListener('submit', async (e) => {
                e.preventDefault();
                const title = document.getElementById('streamTitle').value.trim();
                const url = document.getElementById('streamUrl').value.trim();
                let thumbnail = document.getElementById('streamThumbnail').value.trim();
                const trailerUrl = trailerInput ? trailerInput.value.trim() : '';

                if (!title || !url) return;

                // Unique title constraint check (prevent duplicate title names)
                const streams = StorageDB.getStreams() || [];
                const isDuplicate = streams.some(s => s.title && s.title.trim().toLowerCase() === title.toLowerCase());
                if (isDuplicate) {
                    alert('A stream with this title already exists. Please choose a unique stream title.');
                    document.getElementById('streamTitle').focus();
                    return;
                }

                if (!thumbnail && url && (url.includes('youtube.com') || url.includes('youtu.be'))) {
                    let ytId = '';
                    if (url.includes('embed/')) ytId = url.split('embed/')[1].split('?')[0];
                    else if (url.includes('watch?v=')) ytId = url.split('watch?v=')[1].split('&')[0];
                    else if (url.includes('youtu.be/')) ytId = url.split('youtu.be/')[1].split('?')[0];
                    if (ytId) thumbnail = `https://img.youtube.com/vi/${ytId}/maxresdefault.jpg`;
                }

                const submitBtn = document.getElementById('saveStreamBtn');
                submitBtn.disabled = true;
                submitBtn.textContent = 'Syncing to GitHub...';

                if (trailerUrl) {
                    await saveMediabookTrailerEntry({
                        title,
                        streamUrl: url,
                        thumbnail: thumbnail || '',
                        trailerUrl
                    });
                }
                
                streams.push({
                    title,
                    url,
                    thumbnail: thumbnail || '',
                    models: selectedModels,
                    studios: selectedStudios,
                    type: 'stream',
                    createdAt: Date.now()
                });

                const syncSuccess = await StorageDB.saveStreams(streams, true);

                if (syncSuccess) {
                    window.location.href = '../index.html';
                } else {
                    submitBtn.disabled = false;
                    submitBtn.textContent = 'Save Stream';
                    alert('Stream saved locally, but GitHub sync failed! Please verify your token in localStorage.');
                }
            });
        });

        function renderModelTags() {
            let models = StorageDB.getModels() || [];
            const container = document.getElementById('modelTagsList');

            if (!models || models.length === 0) {
                container.innerHTML = `<span style="color: var(--text-muted); font-size: 0.8rem; padding: 4px;">No models in directory</span>`;
                document.getElementById('modelAZBar').innerHTML = '';
                return;
            }

            models.sort((a, b) => a.name.localeCompare(b.name));

            buildAZBar('modelAZBar', models, modelLetterFilter, (selectedLetter) => {
                modelLetterFilter = selectedLetter;
                renderModelTags();
            });

            let filteredModels = models;
            if (modelLetterFilter !== 'ALL') {
                filteredModels = filteredModels.filter(m => m.name.trim().charAt(0).toUpperCase() === modelLetterFilter);
            }
            if (modelSearchQuery) {
                filteredModels = filteredModels.filter(m => m.name && m.name.toLowerCase().includes(modelSearchQuery));
            }

            container.innerHTML = '';

            if (filteredModels.length === 0) {
                const emptyMsg = modelSearchQuery
                    ? `No models matching '${modelSearchQuery}'`
                    : `No models starting with '${modelLetterFilter}'`;
                container.innerHTML += `<span style="color: var(--text-muted); font-size: 0.8rem; padding: 4px;">${emptyMsg}</span>`;
                return;
            }

            filteredModels.forEach(model => {
                const tag = document.createElement('div');
                tag.className = `tag-pill ${selectedModels.includes(model.name) ? 'selected' : ''}`;
                tag.textContent = model.name;

                tag.onclick = () => {
                    if (selectedModels.includes(model.name)) {
                        selectedModels = selectedModels.filter(m => m !== model.name);
                    } else {
                        selectedModels.push(model.name);
                    }
                    renderModelTags();
                };
                container.appendChild(tag);
            });
        }
    </script>
</body>
</html>
