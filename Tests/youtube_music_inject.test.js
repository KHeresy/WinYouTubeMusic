const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const externalScript = fs.readFileSync(path.join(root, 'Scripts', 'youtube_music_inject.js'), 'utf8');
const mainWindow = fs.readFileSync(path.join(root, 'MainWindow.xaml.cs'), 'utf8');
const fallbackMatch = mainWindow.match(/private string GetEmbeddedScriptFallback\(\)\s*\{\s*return @"([\s\S]*?)";\s*\}/);
assert.ok(fallbackMatch, 'embedded fallback script must exist');
const fallbackScript = fallbackMatch[1].replace(/""/g, '"');

function makePage(script) {
    const messages = [];
    const listeners = {};
    let tick;
    const state = { videoId: 'song-1', playlistId: 'old-list', queueTitle: '', album: 'Song Album', albumUrl: 'https://music.youtube.com/browse/album' };
    const player = {
        getVideoData: () => ({ video_id: state.videoId, list: state.playlistId })
    };
    const location = { pathname: '/', search: '', href: 'https://music.youtube.com/' };
    const document = {
        title: 'YouTube Music',
        addEventListener: (name, listener) => { listeners[name] = listener; },
        getElementById: id => id === 'movie_player' ? player : null,
        querySelector: selector => {
            if (selector === 'ytmusic-player-page #header .title' && state.queueTitle) return { innerText: state.queueTitle };
            if (selector === 'ytmusic-player-bar .subtitle a[href*="browse/"]' && state.albumUrl) return { href: state.albumUrl, innerText: state.album };
            if (selector === 'ytmusic-browse-header-renderer .title' && state.channelTitle) return { innerText: state.channelTitle };
            return null;
        }
    };
    const window = { location, chrome: { webview: { postMessage: message => messages.push(message) } } };
    vm.runInNewContext(script, {
        window, document, navigator: { mediaSession: { metadata: { title: 'Song', artist: 'Artist', album: state.album } } },
        URLSearchParams, console: { warn: () => {} },
        setInterval: callback => { tick = callback; }
    });
    function clickSidebar(id, title) {
        const entry = {
            localName: 'ytmusic-guide-entry-renderer',
            data: {
                formattedTitle: title === undefined ? {} : { runs: [{ text: title }] },
                mouseOverButton: { musicPlayButtonRenderer: { playNavigationEndpoint: { watchPlaylistEndpoint: { playlistId: id } } } }
            }
        };
        listeners.click({ composedPath: () => [{ localName: 'ytmusic-play-button-renderer' }, entry] });
    }
    function latestTrack() {
        return messages.filter(message => message.type === 'trackChange').at(-1);
    }
    function clickOtherPlayButton() {
        listeners.click({ composedPath: () => [{ localName: 'ytmusic-play-button-renderer' }] });
    }
    return { state, location, messages, clickSidebar, clickOtherPlayButton, tick: () => tick(), latestTrack };
}

for (const [name, script] of [['external', externalScript], ['fallback', fallbackScript]]) {
    test(`${name}: sidebar identity matches playback and survives track changes`, () => {
        const page = makePage(script);
        page.clickSidebar('list-1', 'White Album 2');
        page.state.playlistId = 'list-1';
        page.tick();
        assert.equal(page.latestTrack().playlistTitle, 'White Album 2');
        assert.equal(page.latestTrack().playlistUrl, 'https://music.youtube.com/watch?list=list-1');
        page.state.videoId = 'song-2';
        page.state.albumUrl = 'https://music.youtube.com/browse/other-album';
        page.tick();
        assert.equal(page.latestTrack().playlistTitle, 'White Album 2');
        assert.equal(page.latestTrack().playlistUrl, 'https://music.youtube.com/watch?list=list-1');
    });

    test(`${name}: switching playlists never reuses another playlist title`, () => {
        const page = makePage(script);
        page.clickSidebar('list-1', 'White Album 2');
        page.state.playlistId = 'list-1';
        page.tick();
        page.clickSidebar('list-2', 'AMG');
        page.state.playlistId = 'list-2';
        page.tick();
        assert.equal(page.latestTrack().playlistTitle, 'AMG');
        assert.equal(page.latestTrack().playlistUrl, 'https://music.youtube.com/watch?list=list-2');
        page.state.playlistId = 'radio-1';
        page.state.queueTitle = 'Radio';
        page.tick();
        assert.equal(page.latestTrack().playlistTitle, 'Radio');
        assert.notEqual(page.latestTrack().playlistUrl, 'https://music.youtube.com/watch?list=list-2');
    });

    test(`${name}: missing sidebar title does not use the song album`, () => {
        const page = makePage(script);
        page.clickSidebar('list-1', undefined);
        page.state.playlistId = 'list-1';
        page.tick();
        assert.equal(page.latestTrack().playlistTitle, '');
        assert.equal(page.latestTrack().playlistUrl, 'https://music.youtube.com/watch?list=list-1');
    });

    test(`${name}: unknown sidebar id does not use the album and another play restores normal handling`, () => {
        const page = makePage(script);
        page.clickSidebar(undefined, 'White Album 2');
        page.state.playlistId = 'list-1';
        page.tick();
        assert.equal(page.latestTrack().playlistTitle, '');
        page.clickOtherPlayButton();
        page.state.videoId = 'song-2';
        page.tick();
        assert.equal(page.latestTrack().playlistTitle, 'Song Album');
        assert.equal(page.latestTrack().playlistUrl, 'https://music.youtube.com/browse/album');
    });

    test(`${name}: channel page remains identifiable after sidebar playback`, () => {
        const page = makePage(script);
        page.clickSidebar('list-1', 'White Album 2');
        page.state.playlistId = 'list-1';
        page.tick();
        page.location.pathname = '/@SakuraMiko';
        page.location.href = 'https://music.youtube.com/@SakuraMiko';
        page.state.channelTitle = 'Sakura Miko';
        page.tick();
        assert.equal(page.latestTrack().playlistTitle, 'Sakura Miko');
        assert.equal(page.latestTrack().playlistUrl, 'https://music.youtube.com/@SakuraMiko');
    });

    test(`${name}: sidebar playback on a channel page takes precedence`, () => {
        const page = makePage(script);
        page.location.pathname = '/@SakuraMiko';
        page.location.href = 'https://music.youtube.com/@SakuraMiko';
        page.state.channelTitle = 'Sakura Miko';
        page.clickSidebar('list-1', 'White Album 2');
        page.state.playlistId = 'list-1';
        page.tick();
        assert.equal(page.latestTrack().playlistTitle, 'White Album 2');
        assert.equal(page.latestTrack().playlistUrl, 'https://music.youtube.com/watch?list=list-1');
    });

    test(`${name}: album metadata stays available without sidebar playback`, () => {
        const page = makePage(script);
        page.tick();
        assert.equal(page.latestTrack().playlistTitle, 'Song Album');
        assert.equal(page.latestTrack().playlistUrl, 'https://music.youtube.com/browse/album');
    });
}
