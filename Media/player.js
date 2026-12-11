
async function openVideoFromBackend(url, containerId) {
    try {
        const response = await fetch('/api/video/resolve', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ url })
        });

        if (!response.ok) {
            throw new Error('Backend resolution failed');
        }

        const result = await response.json();

        if (!result.success || !result.playerUrl) {
            throw new Error('No playable URL returned');
        }

        await VideoPlayer.init(containerId, {
            url: result.playerUrl
        });

    } catch (error) {
        console.error('Video error:', error);

        const container = document.getElementById(containerId);

        if (container) {
            container.innerHTML = `
                <div style="
                    background:#111;
                    color:white;
                    padding:25px;
                    border-radius:15px;
                    text-align:center;
                ">
                    Unable to load video.
                </div>
            `;
        }
    }
}

const VideoPlayer = {
    async init(containerId, stream) {
        const container = document.getElementById(containerId);
        if (!container) return;

        let rawInput = (stream.url || '').trim();

        // Extract src from iframe embed code
        if (
            rawInput.toLowerCase().includes('<iframe') &&
            rawInput.includes('src=')
        ) {
            const srcMatch = rawInput.match(/src=["']([^"']+)["']/i);

            if (srcMatch && srcMatch[1]) {
                rawInput = srcMatch[1].trim();
            }
        }

        let embedHtml = `
            <div id="playerLoader"
                style="
                    position:absolute;
                    inset:0;
                    display:flex;
                    flex-direction:column;
                    align-items:center;
                    justify-content:center;
                    background:rgba(0,0,0,0.9);
                    z-index:10;
                ">
                <div style="
                    width:45px;
                    height:45px;
                    border:3px solid rgba(255,255,255,0.15);
                    border-top-color:#fff;
                    border-radius:50%;
                    animation:playerSpin 0.8s infinite linear;
                "></div>
            </div>

            <style>
                @keyframes playerSpin {
                    to { transform:rotate(360deg); }
                }
            </style>
        `;

        const ytMatch = rawInput.match(
            /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/
        );

        if (ytMatch && ytMatch[1]) {

            embedHtml += `
                <iframe
                    src="https://www.youtube-nocookie.com/embed/${ytMatch[1]}?autoplay=1&playsinline=1"
                    style="
                        width:100%;
                        height:100%;
                        border:0;
                        border-radius:20px;
                        transform:translateZ(0);
                        will-change:transform;
                    "
                    allow="autoplay; encrypted-media; picture-in-picture"
                    allowfullscreen
                    onload="
                        const loader = this.parentElement.querySelector('#playerLoader');
                        if(loader) loader.style.display='none';
                    ">
                </iframe>
            `;

        } else if (
            /\.(mp4|webm|ogg|mov)(\?.*)?$/i.test(rawInput) ||
            rawInput.includes('.m3u8')
        ) {

            embedHtml += `
                <video
                    src="${rawInput.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"
                    controls
                    autoplay
                    playsinline
                    webkit-playsinline
                    muted
                    style="
                        width:100%;
                        height:100%;
                        border-radius:20px;
                        object-fit:contain;
                        touch-action:manipulation;
                        transform:translateZ(0);
                        will-change:transform;
                    "
                    onloadeddata="
                        const loader = this.parentElement.querySelector('#playerLoader');
                        if(loader) loader.style.display='none';
                    "
                    onerror="
                        const loader = this.parentElement.querySelector('#playerLoader');
                        if(loader) loader.style.display='none';
                    ">
                </video>
            `;

        } else {

            embedHtml += `
                <iframe
                    src="${rawInput.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"
                    style="
                        width:100%;
                        height:100%;
                        border:0;
                        border-radius:20px;
                        transform:translateZ(0);
                        will-change:transform;
                    "
                    allow="autoplay; encrypted-media; picture-in-picture"
                    allowfullscreen
                    onload="
                        const loader = this.parentElement.querySelector('#playerLoader');
                        if(loader) loader.style.display='none';
                    ">
                </iframe>
            `;
        }

        container.innerHTML = `
            <div style="
                position:relative;
                width:100%;
                aspect-ratio:16/9;
                background:#000;
                border-radius:20px;
                overflow:hidden;
                -webkit-overflow-scrolling:touch;
                transform:translateZ(0);
            ">
                ${embedHtml}
            </div>
        `;
    }
};


// Automatically open URLs marked as video links
document.addEventListener('click', function(event) {

    const link = event.target.closest('a[data-video-url]');

    if (!link) return;

    event.preventDefault();

    const url = link.dataset.videoUrl || link.href;

    openVideoFromBackend(url, 'videoContainer');

});
