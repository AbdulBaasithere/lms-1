import test from 'node:test'
import assert from 'node:assert/strict'
import {
  enterElementFullscreen,
  exitDocumentFullscreen,
  getActiveFullscreenElement,
} from '../src/lib/videoFullscreen.ts'

test('getActiveFullscreenElement reads standard and vendor-prefixed fullscreen properties', () => {
  const fakeEl = {} as Element
  assert.equal(getActiveFullscreenElement(null), null)
  assert.equal(getActiveFullscreenElement({}), null)
  assert.equal(getActiveFullscreenElement({ fullscreenElement: fakeEl }), fakeEl)
  assert.equal(getActiveFullscreenElement({ webkitFullscreenElement: fakeEl }), fakeEl)
  assert.equal(getActiveFullscreenElement({ mozFullScreenElement: fakeEl }), fakeEl)
  assert.equal(getActiveFullscreenElement({ msFullscreenElement: fakeEl }), fakeEl)
})

test('enterElementFullscreen uses native requestFullscreen when available and falls back to pseudo on failure', async () => {
  let nativeCalled = 0
  const nativeMode = await enterElementFullscreen({
    requestFullscreen: async () => {
      nativeCalled += 1
    },
  })
  assert.equal(nativeMode, 'native')
  assert.equal(nativeCalled, 1)

  let webkitCalled = 0
  const webkitMode = await enterElementFullscreen({
    webkitRequestFullscreen: () => {
      webkitCalled += 1
    },
  })
  assert.equal(webkitMode, 'native')
  assert.equal(webkitCalled, 1)

  // Blocked by iframe permissions policy or iOS restriction -> falls back cleanly to pseudo fullscreen
  const blockedMode = await enterElementFullscreen({
    requestFullscreen: async () => {
      throw new Error('Permissions check failed')
    },
  })
  assert.equal(blockedMode, 'pseudo')

  assert.equal(await enterElementFullscreen(null), 'pseudo')
  assert.equal(await enterElementFullscreen({}), 'pseudo')
})

test('exitDocumentFullscreen exits active fullscreen cleanly and is a no-op when inactive', async () => {
  let exitCalls = 0
  await exitDocumentFullscreen({
    fullscreenElement: null,
    exitFullscreen: async () => {
      exitCalls += 1
    },
  })
  assert.equal(exitCalls, 0)

  const fakeEl = {} as Element
  await exitDocumentFullscreen({
    fullscreenElement: fakeEl,
    exitFullscreen: async () => {
      exitCalls += 1
    },
  })
  assert.equal(exitCalls, 1)

  let webkitExits = 0
  await exitDocumentFullscreen({
    webkitFullscreenElement: fakeEl,
    webkitExitFullscreen: () => {
      webkitExits += 1
    },
  })
  assert.equal(webkitExits, 1)
})
