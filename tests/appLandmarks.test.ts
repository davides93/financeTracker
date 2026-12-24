import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

describe('App top-level landmarks and skip link', () => {
  const vitePromise = createServer({
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
    logLevel: 'silent',
  })

  after(async () => {
    const vite = await vitePromise
    await vite.close()
  })

  test('renders skip link, sibling <aside> and <main id="main-content"> inside <div class="app-shell">', async () => {
    const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
    })

    let html: string
    try {
      const vite = await vitePromise
      const { initializeStorage } = (await vite.ssrLoadModule('/src/vaultStorage.ts')) as {
        initializeStorage: () => Promise<void>
      }
      await initializeStorage()
      const { default: App } = (await vite.ssrLoadModule('/src/App.tsx')) as {
        default: React.ComponentType
      }

      html = renderToStaticMarkup(React.createElement(App))
    } finally {
      if (previousStorage) {
        Object.defineProperty(globalThis, 'localStorage', previousStorage)
      } else {
        Reflect.deleteProperty(globalThis, 'localStorage')
      }
    }

    assert.match(html, /^<div class="app-shell">/)
    assert.match(
      html,
      /^<div class="app-shell"><a href="#main-content" class="skip-link">Salta al contenuto principale<\/a><aside class="sidebar">/,
    )
    assert.match(html, /<\/aside><main id="main-content" class="workspace" tabindex="-1">/)
    assert.match(html, /<\/main><\/div>$/)

    const mainMatches = html.match(/<main\b/g) ?? []
    assert.equal(mainMatches.length, 1, 'should render exactly one <main> landmark')

    const asideStart = html.indexOf('<aside class="sidebar">')
    const asideEnd = html.indexOf('</aside>')
    const mainStart = html.indexOf('<main id="main-content"')
    assert.ok(asideStart !== -1 && asideEnd !== -1 && mainStart !== -1)
    assert.ok(
      asideEnd < mainStart,
      '<aside> must close before <main> opens so landmarks are siblings',
    )
  })
})
