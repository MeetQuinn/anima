import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { handleDocsClick } from '../../../docs/.vitepress/theme/actions'
import homepage from '../../../docs/index.md?raw'
import film from '../../../docs/how-it-works.md?raw'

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
    ).toContain('canary')
  })

  it('carries both details from Slack and Linear into the Zoom preview', () => {
    const example = document.querySelector('#continuity [role="group"]')!
    const details = (selector: string) =>
      Array.from(example.querySelectorAll(selector), (mark) => mark.textContent)
    const facts = details('.mem-facts mark')
    expect(new Set(facts).size).toBe(2)
    expect(details('.mem-result mark')).toEqual(facts)
    expect(example.querySelector('.mem-result .preview-label')?.textContent).toBe('Preview')
  })

  it('shows one sales analyst serving three colleagues across Slack and Linear', () => {
    const share = document.querySelector('#share')!
    const report = document.querySelector('#how .slack-scene .artifact-chip')?.textContent?.trim()
    expect(report).toBe('Renewals.xlsx')
    expect(share.querySelector('.exchange')?.textContent).toContain('this week’s pipeline report')
    expect(share.querySelector('.artifact-chip')?.textContent?.trim()).toBe('Pipeline.xlsx')
    expect(share.querySelector('.resources')?.textContent).toContain('CRM read access')
    const requests = Array.from(share.querySelectorAll('.delivery'))
    expect(
      requests.map((request) => request.querySelector('.channel img')?.getAttribute('alt')),
    ).toEqual(['Slack', 'Linear', 'Slack'])
    expect(requests.map((request) => request.querySelector('.exchange b')?.textContent)).toEqual([
      'Jamie',
      'Sam',
      'Maya',
    ])
    for (const request of requests) {
      expect(request.querySelector('.exchange:last-child b')?.textContent).toContain('Nora')
    }
    expect(share.querySelector('a[href="./guide/quickstart"]')).toBeTruthy()
  })

  it('distinguishes the examples from the full How it works page', () => {
    const howItWorks = document.querySelector('header a[href="./how-it-works"]')
    expect(howItWorks?.textContent).toBe('How it works')
    expect(document.querySelector('footer a[href="./how-it-works"]')).toBeTruthy()
    expect(document.querySelector('#continuity a[href="./how-it-works"]')).toBeTruthy()
    expect(document.querySelector('.hero a[href="#how"]')?.textContent).toContain('See examples')
  })

  it('opens the team demo on demand and pauses it on close', async () => {
    const dialog = document.querySelector('dialog')!
    const video = dialog.querySelector('video')!
    expect(video.preload).toBe('none')
    expect(video.autoplay).toBe(false)
    const portrait = video.querySelector('source[media]')
    const landscape = video.querySelector('source:not([media])')
    expect(portrait?.getAttribute('src')).toBe('/home/anima-team-portrait.mp4?v=2')
    expect(landscape?.getAttribute('src')).toBe('/home/anima-team-demo.mp4?v=2')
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

  it('lets the visitor try the dark mode example without changing the docs theme', () => {
    const theme = document.querySelector<HTMLButtonElement>('button[role="switch"]')!
    const root = document.getElementById('home')!
    const [portrait, nightTable] = root.querySelectorAll<HTMLSourceElement>('#vision source')
    expect(portrait?.srcset).toBe('/home/colleagues-mobile.svg')
    expect(nightTable?.srcset).toBe('/home/table-night.svg')
    expect(nightTable?.media).toBe('not all')
    expect(root.querySelector('#vision img')?.getAttribute('src')).toBe('/home/table-day.svg')
    const initialTheme = document.documentElement.className
    expect(theme.getAttribute('aria-checked')).toBe('false')
    theme.querySelector('svg')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(root.classList.contains('night')).toBe(true)
    expect(nightTable?.media).toBe('all')
    expect(theme.getAttribute('aria-checked')).toBe('true')
    expect(theme.textContent).toContain('How’s this?')
    expect(document.documentElement.className).toBe(initialTheme)
    theme.click()
    expect(root.classList.contains('night')).toBe(false)
    expect(nightTable?.media).toBe('not all')
    expect(theme.getAttribute('aria-checked')).toBe('false')
    expect(theme.textContent).toContain('Done! Try it.')
  })

  it('copies the displayed command even after navigating away and back', async () => {
    const first = document.querySelector<HTMLButtonElement>('.command button')!
    first.click()
    expect(writeText).toHaveBeenCalledWith(document.querySelector('code')!.textContent)
    show(film)
    document.querySelector<HTMLButtonElement>('[data-command]')!.click()
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('https://anima.meetquinn.ai/'))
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

  it('keeps the film playable after a failed first attempt', async () => {
    show(film)
    const video = document.querySelector('video')!
    const play = document.querySelector<HTMLButtonElement>('[data-play-video]')!
    video.play = vi.fn().mockRejectedValueOnce(new Error('blocked')).mockResolvedValue(undefined)
    play.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(play.hidden).toBe(false)
    expect(video.controls).toBe(false)
    play.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(play.hidden).toBe(true)
    expect(video.controls).toBe(true)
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
