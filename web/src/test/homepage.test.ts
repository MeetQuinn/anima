import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { handleDocsClick } from '../../../docs/.vitepress/theme/actions'
import homepage from '../../../docs/index.md?raw'

function show(markdown: string) {
  document.body.innerHTML = markdown.replace(/^---[\s\S]+?---/, '')
}

describe('public site', () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    document.addEventListener('click', handleDocsClick)
    show(homepage)
  })

  afterEach(() => {
    document.removeEventListener('click', handleDocsClick)
    document.body.innerHTML = ''
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('keeps the setup guide, platform guides and local destinations reachable', () => {
    for (const page of [
      'quickstart',
      'connect-slack',
      'connect-feishu',
      'connect-linear',
      'connect-zoom',
    ]) {
      expect(document.querySelector(`a[href="./guide/${page}"]`)).toBeTruthy()
    }
    for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
      expect(document.getElementById(link.hash.slice(1))).toBeTruthy()
    }
  })

  it('shows Zoom as a preview and keeps the setup choices clear', () => {
    const zoom = document.querySelector('.platforms a[href="./guide/connect-zoom"]')
    expect(zoom?.textContent).toContain('Preview')
    expect(document.querySelector('.zoom-scene')?.getAttribute('aria-label')).toMatch(/preview/i)
    const setup = document.querySelector('#setup details')!
    expect(setup.querySelector('a[href="./guide/connect-feishu"]')).toBeTruthy()
    expect(
      setup.querySelector('a[href="./guide/connect-zoom"]')?.parentElement?.textContent,
    ).toContain('Anima 0.1.40')
  })

  it('carries the customer request and completed Linear work into the Zoom preview', () => {
    const example = document.querySelector('#continuity [role="group"]')!
    const details = (selector: string) =>
      Array.from(example.querySelectorAll(selector), (mark) => mark.textContent)
    expect(example.getAttribute('aria-label')).toContain('Maya shares a customer request')
    expect(example.getAttribute('aria-label')).toContain('Sam completes the feature in Linear')
    expect(details('.from-slack mark')).toEqual(['Acme'])
    expect(details('.shipped mark')).toEqual(['2× speed'])
    expect(details('.mem-result mark').sort()).toEqual(details('.mem-facts mark').sort())
    expect(example.querySelector('.shipped .mem-bar span')?.textContent).toBe('VID-218')
    expect(example.querySelector('.ownership')?.textContent).toContain('Done')
    expect(example.querySelector('.ownership')?.textContent).toContain('Sam')
    expect(example.querySelector('.mem-result .preview-label')?.textContent).toBe('Preview')
  })

  it('shows one AI engineer helping sales, customer success and engineering', () => {
    const share = document.querySelector('#share')!
    const report = document.querySelector('#how .slack-scene .artifact-chip')?.textContent?.trim()
    expect(report).toBe('Renewals.xlsx')
    expect(share.querySelector('h3')?.textContent).toBe('Kai')
    expect(share.querySelector('.identity small')?.textContent).toBe('AI engineer')
    expect(share.textContent).toContain('Codebase access')
    expect(share.textContent).toContain('Product guides')
    expect(share.textContent).toContain('System logs')
    const requests = Array.from(share.querySelectorAll('.delivery'))
    expect(
      requests.map((request) => request.querySelector('.channel img')?.getAttribute('alt')),
    ).toEqual(['Slack', 'Slack', 'Slack'])
    expect(requests.map((request) => request.querySelector('.channel')?.textContent)).toEqual([
      expect.stringContaining('# sales'),
      expect.stringContaining('# customer-success'),
      expect.stringContaining('# engineering'),
    ])
    expect(requests.map((request) => request.querySelector('.exchange b')?.textContent)).toEqual([
      'Jamie',
      'Maya',
      'Sam',
    ])
    for (const request of requests) {
      expect(request.querySelector('.exchange:last-child b')?.textContent).toContain('Kai')
    }
    expect(requests[0]?.textContent).toContain('SSO')
    expect(requests[1]?.textContent).toMatch(/sync.*data/i)
    expect(requests[2]?.textContent).toContain('Fix ready for review')
    expect(share.querySelector('a[href="./guide/quickstart"]')).toBeTruthy()
  })

  it('leads from the first screen to the examples', () => {
    expect(document.querySelector('.hero a[href="#how"]')?.textContent).toContain('See examples')
  })

  it('opens the team demo on demand and pauses it on close', async () => {
    const dialog = document.querySelector('dialog')!
    const video = dialog.querySelector('video')!
    expect(video.preload).toBe('none')
    expect(video.autoplay).toBe(false)
    const portrait = video.querySelector('source[media]')
    const landscape = video.querySelector('source:not([media])')
    expect(portrait?.getAttribute('src')).toBe('/home/anima-team-portrait.mp4?v=3')
    expect(landscape?.getAttribute('src')).toBe('/home/anima-team-demo.mp4?v=3')
    dialog.showModal = vi.fn()
    dialog.close = vi.fn(() => {
      dialog.dispatchEvent(new Event('close'))
    })
    video.play = vi.fn().mockRejectedValueOnce(new Error('blocked')).mockResolvedValue(undefined)
    video.pause = vi.fn()

    const scene = document.querySelector('#ai-team')!
    const play = scene.querySelector<HTMLButtonElement>('.demo-thread [data-team-demo]')!
    expect(scene.querySelector('.town')).toBeTruthy()
    expect(play.textContent).toContain('30 sec')
    play.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(dialog.showModal).toHaveBeenCalledOnce()
    expect(video.controls).toBe(true)
    dialog.click()
    expect(video.pause).toHaveBeenCalledOnce()

    play.click()
    expect(video.play).toHaveBeenCalledTimes(2)
    dialog.dispatchEvent(new Event('close'))
    expect(video.pause).toHaveBeenCalledTimes(2)
  })

  it('offers one install command with expandable requirements and links to the guides', () => {
    const setup = document.getElementById('setup')!
    const requirements = setup.querySelector('details')!
    expect(setup.querySelectorAll('[data-command]')).toHaveLength(1)
    expect(requirements.open).toBe(false)
    expect(setup.querySelector('a[href="./security-and-data"]')?.closest('details')).toBeNull()
    requirements.querySelector('summary')!.click()
    expect(requirements.open).toBe(true)
    expect(requirements.querySelector('a[href="./guide/providers"]')).toBeTruthy()
    expect(requirements.querySelector('a[href="./guide/connect-linear"]')).toBeTruthy()
    expect(setup.querySelector('a[href="./guide/quickstart"]')).toBeTruthy()
    expect(document.querySelector('footer a[href="./security-and-data"]')).toBeTruthy()
  })

  it('keeps the same team in the hero and the final gathering', () => {
    const hero = document.querySelector('.hero')!
    expect(hero.querySelector('.human [role=img]')?.getAttribute('aria-label')).toContain('Jamie')
    expect(hero.querySelector('.partner [role=img]')?.getAttribute('aria-label')).toContain('Kai')
    const gathering = document.querySelector<SVGElement>('#vision .gathering svg[role="img"]')!
    expect(gathering.getAttribute('aria-label')).toContain('Sam, Jamie and Maya')
    expect(gathering.getAttribute('aria-label')).toContain('Nora, Kai, Milo')
    expect(gathering.querySelector('image#team-at-table')?.getAttribute('href')).toBe(
      '/home/team-table.webp',
    )
  })

  it('lets the visitor try dark mode without changing the docs theme', () => {
    const theme = document.querySelector<HTMLButtonElement>('button[role="switch"]')!
    const root = document.getElementById('home')!
    const initialTheme = document.documentElement.className
    expect(theme.getAttribute('aria-checked')).toBe('false')
    theme.querySelector('svg')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(root.classList.contains('night')).toBe(true)
    expect(theme.getAttribute('aria-checked')).toBe('true')
    expect(theme.textContent).toContain('How’s this?')
    expect(document.documentElement.className).toBe(initialTheme)
    theme.click()
    expect(root.classList.contains('night')).toBe(false)
    expect(theme.getAttribute('aria-checked')).toBe('false')
    expect(theme.textContent).toContain('Done! Try it.')
  })

  it('copies the displayed command even after navigating away and back', async () => {
    const first = document.querySelector<HTMLButtonElement>('.command button')!
    first.click()
    expect(writeText).toHaveBeenCalledWith(document.querySelector('code')!.textContent)
    show('')
    show(homepage)
    const current = document.querySelector<HTMLButtonElement>('.command button')!
    expect(current).not.toBe(first)
    current.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(current.textContent).toBe('Copied')
    expect(current.hasAttribute('data-copied')).toBe(true)
    await vi.advanceTimersByTimeAsync(1600)
    expect(current.textContent).toBe('Copy')
    expect(current.hasAttribute('data-copied')).toBe(false)
    expect(current.disabled).toBe(false)
  })

  it('recovers from clipboard errors without reporting success', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'))
    const button = document.querySelector<HTMLButtonElement>('.command button')!
    const original = button.textContent
    button.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(button.textContent).toBe('Copy failed')
    expect(button.hasAttribute('data-copied')).toBe(false)
    await vi.advanceTimersByTimeAsync(1600)
    expect(button.textContent).toBe(original)
    expect(button.disabled).toBe(false)
  })
})
