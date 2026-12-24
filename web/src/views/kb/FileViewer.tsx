import { Children, isValidElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { remarkWrittenLines } from './lib/remark-written-lines';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import { Highlight, themes } from 'prism-react-renderer';
import { useNavigate } from 'react-router-dom';
import { ButtonLink } from '@/components/ui/button';
import { TextLink } from '@/components/ui/link';
import { Empty, InlineError } from '@/components/ui/notice';
import { formatBytes } from '@/lib/format';
import { parseFrontmatter } from '@shared/frontmatter';
import type { FrontmatterEntry } from '@shared/frontmatter';
import { kbFileKind } from '@shared/kb-file-types';
import type { KbFile } from '@shared/kb';
import { CodeView } from './CodeView';
import { CopyButton, HeadingAnchor } from './FileChrome';
export { FileOverflowMenu, TocButton } from './FileChrome';
import { DocOutline, OutlineLinks } from './DocOutline';
import { DocProperties } from './DocProperties';
import { ImageLightbox } from './ImageLightbox';
import { MermaidBlock } from './MermaidBlock';
import { ALERT_META, alertTypeFromClassName, rehypeGithubAlerts } from './lib/github-alerts';
import { useMathRendering } from './lib/math-rendering';
export { extractToc, lineFromHash } from './lib/markdown-toc';
import {
  extractToc,
  replaceLocationHash,
  resolveHeadingId,
  slugify,
  stripExplicitHeadingIds,
} from './lib/markdown-toc';
import type { HeadingNode } from './lib/markdown-toc';
import { markRanges, rangesOf, type FoundText } from './lib/found-text';
import { resolveKbHref, resolveRawSrc, resolveSrcset, sourceMatchesLight } from './lib/kb-links';
import type { HastElement } from './lib/kb-links';
export { loadSessionViewMode, saveSessionViewMode } from './lib/view-prefs';
import type { ViewMode } from './lib/view-prefs';
export type { ViewMode } from './lib/view-prefs';

/** Over a file shown in a frame of its own: the same file with the whole window to it. */
function OpenInTab({ href }: { href: string }) {
  return (
    <div className="flex h-9 shrink-0 items-center justify-end border-b border-border-soft px-3">
      <ButtonLink variant="quiet" size="xs" href={href}>
        <ExternalLink aria-hidden="true" />
        Open in new tab
      </ButtonLink>
    </div>
  );
}

function childrenText(children: ReactNode): string {
  return Children.toArray(children)
    .map((child) =>
      typeof child === 'string'
        ? child
        : isValidElement(child)
          ? childrenText((child.props as { children?: ReactNode }).children)
          : '',
    )
    .join('');
}

function makeHeading(
  Tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6',
  idsByLine: Map<number, string>,
) {
  return function Heading({
    children,
    node,
    className,
    ...props
  }: React.ComponentPropsWithoutRef<'h1'> & { children?: ReactNode; node?: HeadingNode }) {
    const line = node?.position?.start?.line;
    const id = (typeof line === 'number' ? idsByLine.get(line) : undefined) ?? slugify(childrenText(children));
    return (
      <Tag
        {...props}
        id={id}
        onClick={() => {
          replaceLocationHash(id);
        }}
        className={['group relative cursor-pointer', className].filter(Boolean).join(' ')}
      >
        <HeadingAnchor id={id} />
        {children}
      </Tag>
    );
  };
}

function makeHeadingComponents(idsByLine: Map<number, string>) {
  return {
    h1: makeHeading('h1', idsByLine),
    h2: makeHeading('h2', idsByLine),
    h3: makeHeading('h3', idsByLine),
    h4: makeHeading('h4', idsByLine),
    h5: makeHeading('h5', idsByLine),
    h6: makeHeading('h6', idsByLine),
  };
}

/** The document's title, with what the document says about itself under it. */
function withProperties(
  Heading: ReturnType<typeof makeHeading>,
  titleLine: number | undefined,
  entries: FrontmatterEntry[] | null,
) {
  return function Title(props: React.ComponentProps<typeof Heading>) {
    if (props.node?.position?.start?.line !== titleLine) return <Heading {...props} />;
    return (
      <>
        <Heading {...props} className="doc-title" />
        {entries && <DocProperties entries={entries} />}
      </>
    );
  };
}

/** Stable ref API so in-doc `#` links can scroll without remounting ReactMarkdown. */
type AnchorScrollApi = {
  scrollToHash: (hash: string) => boolean;
};

const ALIGN_TAGS = ['div', 'p', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th'] as const;

const sanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'picture', 'source', 'details', 'summary'],
  attributes: {
    ...defaultSchema.attributes,
    source: ['srcSet', 'srcset', 'media', 'type', 'sizes', 'width', 'height'],
    img: [...(defaultSchema.attributes?.img ?? []), 'align', 'width', 'height', 'loading'],
    details: [...(defaultSchema.attributes?.details ?? []), 'open'],
    // KaTeX needs no extra allowlist here. remark-math emits the LaTeX on
    // <code class="language-math math-inline|math-display"> elements; rehypeKatex
    // runs AFTER rehypeSanitize (see rehypePlugins) and keys off `language-math`,
    // which the default schema already preserves on <code> (the same language-*
    // allowance fenced-code highlighting relies on). Inline vs display is derived
    // structurally (inline <code> vs <pre>), not from the math-inline/display
    // classes sanitize strips, so both render correctly with the default schema.
    // KaTeX runs with trust:false (no \href / raw HTML). Verified: inline +
    // display math both produce .katex / .katex-display output.
    // GitHub-style alert blockquotes: the rehypeGithubAlerts transform tags the
    // <blockquote> with these classes; restrict the allowlist to exactly them.
    blockquote: [
      ...(defaultSchema.attributes?.blockquote ?? []),
      [
        'className',
        'markdown-alert',
        'markdown-alert-note',
        'markdown-alert-tip',
        'markdown-alert-important',
        'markdown-alert-warning',
        'markdown-alert-caution',
      ],
    ],
    ...Object.fromEntries(
      ALIGN_TAGS.map((tag) => [tag, [...(defaultSchema.attributes?.[tag] ?? []), 'align']]),
    ),
  },
};

// Where a file's bytes are, and its page here. A Knowledge base and an agent's
// home each have their own.
export interface FileLinks {
  rawPath: (filePath: string) => string;
  browsePath: (filePath: string) => string;
}

// What the viewer reads of a file.
export type RenderableFile = Pick<
  KbFile,
  'name' | 'kind' | 'size' | 'language' | 'content' | 'truncated' | 'title'
>;

function makeLinkComponent(
  links: FileLinks,
  currentFilePath: string,
  anchorScrollRef: { current: AnchorScrollApi | null },
) {
  return function FileLink({
    href,
    children,
    ...rest
  }: React.ComponentPropsWithoutRef<'a'>) {
    // useNavigate lives HERE, not threaded in from FileContent: its identity
    // changes with every router location update, and a changed argument would
    // recreate the markdownComponents memo. A components-prop change makes
    // ReactMarkdown REMOUNT the whole rendered tree - detaching a deep-link
    // scroll target mid-flight and orphaning captured heading nodes (#493
    // gate). Inside the component it is just a hook read; identity stays put.
    // Same reason the scroll API is a ref: clicking `#` must not remount.
    const navigate = useNavigate();
    // In-page anchor (TOC, heading references). Bare <a href="#…"> often fails
    // inside the markdown overflow scroller, and hand-written short hashes
    // (e.g. `#000439`) need resolveHeadingId against slugified heading ids.
    if (!href || href.startsWith('#')) {
      return (
        <a
          href={href}
          {...rest}
          onClick={(e) => {
            if (!href || href === '#') return;
            e.preventDefault();
            anchorScrollRef.current?.scrollToHash(href.slice(1));
          }}
        >
          {children}
        </a>
      );
    }
    // Absolute URL → open in new tab
    if (/^[a-z][a-z\d+\-.]*:/i.test(href)) {
      return <a href={href} target="_blank" rel="noreferrer" {...rest}>{children}</a>;
    }
    // Relative path → resolve and navigate within the same surface
    const resolved = resolveKbHref(href, currentFilePath);
    if (!resolved) {
      return <a href={href} target="_blank" rel="noreferrer" {...rest}>{children}</a>;
    }
    const to = links.browsePath(resolved.path) + resolved.hash;
    return (
      <a
        href={to}
        onClick={(e) => {
          e.preventDefault();
          navigate(to);
        }}
        {...rest}
      >
        {children}
      </a>
    );
  };
}

export function FileContent({
  filePath,
  file,
  loading,
  error,
  links,
  mode,
  found,
  scroll,
}: {
  filePath: string;
  file: RenderableFile | undefined;
  loading: boolean;
  error: Error | null;
  links: FileLinks;
  mode: ViewMode;
  // What a search found in here: marked, and where the reading starts.
  found?: FoundText;
  // Where to start in a document the reader comes back to, and where they are now.
  scroll?: { start: number | undefined; onChange: (top: number) => void };
}) {
  const rawUrl = links.rawPath(filePath);
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchorScrollRef = useRef<AnchorScrollApi | null>(null);
  const { entries: frontmatter, body: markdownBody } = useMemo(() => {
    if (file?.kind !== 'markdown' || !file.content) return { entries: null, body: '' };
    return parseFrontmatter(file.content);
  }, [file]);
  // TOC of the rendered body: keys heading ids by line for the heading
  // components, and feeds the wide-screen "On this page" rail. Parsed from the
  // raw body so `{#explicit-id}` markers still contribute anchors.
  const tocEntries = useMemo(() => {
    if (file?.kind !== 'markdown' || !markdownBody) return [];
    return extractToc(markdownBody);
  }, [file, markdownBody]);
  // Render without `{#id}` markers — they are authoring syntax, not prose.
  const renderMarkdownBody = useMemo(
    () => (markdownBody ? stripExplicitHeadingIds(markdownBody) : ''),
    [markdownBody],
  );
  // KaTeX loads on first use; a math document's body waits for it (see
  // math-rendering.ts), so the scroll effects below re-run when it appears.
  const math = useMathRendering(renderMarkdownBody);
  const headingIdsByLine = useMemo(
    () => new Map(tocEntries.map((entry) => [entry.line, entry.id])),
    [tocEntries],
  );
  const headingIdList = useMemo(() => tocEntries.map((entry) => entry.id), [tocEntries]);
  // A document is named by its first top heading; one without any, by its file.
  const titleLine = tocEntries.find((entry) => entry.depth === 1)?.line;
  const outline = useMemo(() => tocEntries.filter((entry) => entry.line !== titleLine), [tocEntries, titleLine]);
  // Which heading the reader is at, for the rail's active highlight. Driven by
  // the same scroll handler that keeps the URL hash aligned.
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  // The rail earns its space only on docs long enough to need scanning.
  const showTocRail = outline.length >= 3;

  const showAsCode = file?.kind === 'markdown' && mode === 'code';

  // A programmatic smooth scroll in flight (deep-link landing or TOC click).
  // While set, the scroll-sync effect must not rewrite the hash or the rail
  // highlight from intermediate positions - otherwise the mid-flight sync
  // replaces the target hash, and any effect re-run (file identity settling,
  // query refetch) re-reads the stolen hash and re-targets the wrong heading.
  // Cleared on arrival, or by the deadline in case the scroll gets aborted.
  const pendingScrollRef = useRef<{ id: string; until: number } | null>(null);
  const beginProgrammaticScroll = useCallback((id: string) => {
    pendingScrollRef.current = { id, until: Date.now() + 2000 };
  }, []);

  const scrollToHash = useCallback(
    (hash: string) => {
      const resolved = resolveHeadingId(hash, headingIdList) ?? hash;
      const el = document.getElementById(resolved);
      if (!el?.id) return false;
      beginProgrammaticScroll(el.id);
      el.scrollIntoView({ behavior: 'smooth' });
      replaceLocationHash(el.id);
      setActiveHeadingId(el.id);
      return true;
    },
    [beginProgrammaticScroll, headingIdList],
  );
  useEffect(() => {
    anchorScrollRef.current = { scrollToHash };
  }, [scrollToHash]);

  // Scroll to hash target after markdown renders. This effect OWNS the
  // incoming deep link: it seeds the rail highlight and lands the scroll. The
  // scroll-driven sync below must never geometry-seed over it - a fresh load
  // sits at scrollTop 0, so a geometry seed would rewrite a valid deep link
  // to the first heading before this scroll fires (#493 gate, Milo).
  // Once per document: the hash follows the reader, so landing again when the
  // document changes would pull them back to the top of the section they are in.
  const startRef = useRef(scroll?.start);
  const landedRef = useRef<string | null>(null);
  useEffect(() => {
    if (file?.kind !== 'markdown' || mode !== 'preview') return;
    if (landedRef.current === filePath || math.state === 'loading') return;
    const scroller = scrollRef.current;
    const start = startRef.current;
    if (start !== undefined && scroller) {
      startRef.current = undefined;
      landedRef.current = filePath;
      scroller.scrollTop = start;
      // Going back, the browser itself then jumps to the heading in the address.
      window.requestAnimationFrame(() => {
        scroller.scrollTop = start;
      });
      return;
    }
    const hash = window.location.hash.slice(1);
    if (!hash) {
      landedRef.current = filePath;
      return;
    }
    const resolved = resolveHeadingId(hash, headingIdList) ?? hash;
    const el = document.getElementById(resolved);
    if (el) {
      beginProgrammaticScroll(el.id);
      // Small delay to let ReactMarkdown finish rendering. The rail highlight
      // seeds here too (not synchronously) so the effect never cascades a
      // render; 100ms later the scroll starts anyway.
      const t = setTimeout(() => {
        if (tocEntries.some((entry) => entry.id === el.id)) setActiveHeadingId(el.id);
        el.scrollIntoView({ behavior: 'smooth' });
        landedRef.current = filePath;
        // Canonicalize short author hashes (`#000439`) to the real heading id.
        replaceLocationHash(el.id);
      }, 100);
      return () => clearTimeout(t);
    }
  }, [file, filePath, mode, tocEntries, headingIdList, beginProgrammaticScroll, math.state]);

  // The passage is held in place while the page is still growing above it (pictures
  // get their height as they load), until the reader moves.
  const leftFoundRef = useRef<FoundText | undefined>(undefined);
  useEffect(() => {
    const scroller = scrollRef.current;
    const page = scroller?.querySelector('.md-prose');
    if (!found || !scroller || !page || mode !== 'preview' || math.state === 'loading') return;
    const { all, first } = rangesOf(page, found);
    const unmark = markRanges(all);
    if (!first || leftFoundRef.current === found) return unmark;
    for (let fold = first.startContainer.parentElement?.closest('details'); fold; fold = fold.parentElement?.closest('details')) {
      fold.open = true;
    }
    const grows = new ResizeObserver(() => {
      scroller.scrollTop += first.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight / 3;
    });
    grows.observe(page);
    const holding = new AbortController();
    const letGo = () => {
      leftFoundRef.current = found;
      grows.disconnect();
      holding.abort();
    };
    // Anywhere: the outline moves the reader too, and on a phone it is a sheet of its own.
    for (const move of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) {
      window.addEventListener(move, letGo, { capture: true, passive: true, signal: holding.signal });
    }
    return () => {
      grows.disconnect();
      holding.abort();
      unmark();
    };
  }, [found, file, mode, math.state]);

  // Keep the hash aligned with the heading closest to the top of the markdown
  // scroller. This preserves shareable anchors while reading long KB docs.
  useEffect(() => {
    if (file?.kind !== 'markdown' || mode !== 'preview') return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const root: HTMLDivElement = scroller;
    // Query per sync, not once at arm time: a captured NodeList goes stale if
    // ReactMarkdown remounts its tree (all rects read 0 for detached nodes,
    // which made "active" resolve to the LAST heading - #493 gate).
    const headingsOf = () =>
      Array.from(
        root.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]'),
      );

    let frame = 0;
    function syncHash(writeHash: boolean) {
      frame = 0;
      const headings = headingsOf();
      if (headings.length === 0) return;
      const edge = root.getBoundingClientRect().top + 24;
      let active = headings[0];
      for (const heading of headings) {
        if (heading.getBoundingClientRect().top <= edge) active = heading;
        else break;
      }
      if (!active?.id) return;
      const pending = pendingScrollRef.current;
      if (pending && Date.now() < pending.until) {
        // A programmatic scroll owns the hash until it lands on its target.
        if (active.id !== pending.id) return;
        pendingScrollRef.current = null;
      } else {
        pendingScrollRef.current = null;
      }
      if (writeHash) replaceLocationHash(active.id);
      setActiveHeadingId(active.id);
    }
    function onScroll() {
      if (frame) return;
      frame = window.requestAnimationFrame(() => syncHash(true));
    }

    // Seed the rail highlight for the current position, then follow
    // scrolling. The seed only paints the rail - it never writes the URL, so
    // an incoming hash survives: a heading hash is landed by the deep-link
    // effect above, and an unknown hash (stale slug, non-heading anchor) is
    // simply preserved instead of being rewritten to the first heading.
    // Scroll-driven passes DO write, keeping the anchor shareable mid-read.
    // Short author hashes (`#000439`) resolve via resolveHeadingId — treat
    // those as owned by the deep-link effect too, don't geometry-seed over them.
    const incoming = window.location.hash.slice(1);
    const resolvedIncoming = incoming
      ? resolveHeadingId(incoming, headingIdList) ??
        (headingsOf().some((heading) => heading.id === incoming) ? incoming : null)
      : null;
    if (!resolvedIncoming) {
      frame = window.requestAnimationFrame(() => syncHash(false));
    }
    root.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      root.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [file, mode, headingIdList, math.state]);

  // Memoised so ReactMarkdown sees stable component references (avoids remounting
  // all links on every parent re-render while the file content stays the same).
  // anchorScrollRef is stable; in-doc `#` clicks read `.current` at click time.
  const markdownComponents = useMemo(
    () => ({
      a: makeLinkComponent(links, filePath, anchorScrollRef),
      ...makeHeadingComponents(headingIdsByLine),
      h1: withProperties(makeHeading('h1', headingIdsByLine), titleLine, frontmatter),
      img: ({ src, alt }: React.ComponentPropsWithoutRef<'img'>) => {
        let resolvedSrc = src ?? '';
        if (resolvedSrc && !/^[a-z][a-z\d+\-.]*:/i.test(resolvedSrc) && !resolvedSrc.startsWith('#')) {
          const resolved = resolveKbHref(resolvedSrc, filePath);
          if (resolved) {
            resolvedSrc = links.rawPath(resolved.path);
          }
        }
        // `![demo](clip.mp4)` embeds a player: the image syntax is the one way to
        // place media in Markdown that survives sanitizing.
        if (kbFileKind(resolvedSrc.split(/[?#]/, 1)[0] ?? '') === 'video') {
          return (
            <video
              src={resolvedSrc}
              title={alt ?? ''}
              controls
              preload="metadata"
              playsInline
              className="my-2 max-h-[70vh] max-w-full rounded-sm bg-black"
            />
          );
        }
        return <ImageLightbox src={resolvedSrc} alt={alt ?? ''} />;
      },
      // The KB content panel is always a light surface (the dashboard has no
      // dark theme for content), so resolve <picture> to its light variant
      // rather than following the viewer's OS color scheme — otherwise an
      // OS-dark user gets the dark-mode asset washed out on our light panel.
      // We collapse the <picture> to the chosen <img> built straight from the
      // hast node (resolving relative asset paths) instead of routing the inner
      // <img> through the lightbox.
      picture: ({ node }: { node?: HastElement }) => {
        let chosenSrc: string | null = null;
        let fallback: { src: string; alt: string; width?: string } | null = null;
        for (const child of node?.children ?? []) {
          if (child.type !== 'element') continue;
          const p = child.properties ?? {};
          if (child.tagName === 'source' && !chosenSrc && sourceMatchesLight(p.media)) {
            const srcset = resolveSrcset(p.srcSet ?? p.srcset, links.rawPath, filePath);
            const first = srcset ? srcset.split(',')[0]?.trim().split(/\s+/)[0] : '';
            if (first) chosenSrc = first;
          } else if (child.tagName === 'img' && !fallback) {
            fallback = {
              src: resolveRawSrc(typeof p.src === 'string' ? p.src : '', links.rawPath, filePath),
              alt: typeof p.alt === 'string' ? p.alt : '',
              width: p.width != null ? String(p.width) : undefined,
            };
          }
        }
        const src = chosenSrc ?? fallback?.src;
        if (!src) return null;
        return (
          <img
            src={src}
            alt={fallback?.alt ?? ''}
            width={fallback?.width}
            className="inline-block h-auto max-w-full"
          />
        );
      },
      // GitHub-style alert: rehypeGithubAlerts tagged the blockquote; render the
      // lucide icon + title here so the glyph is a real React element. Plain
      // blockquotes fall through to the default rendering.
      blockquote: ({
        node,
        children,
        ...props
      }: React.ComponentPropsWithoutRef<'blockquote'> & { node?: HastElement }) => {
        const alert = alertTypeFromClassName(node?.properties?.className);
        if (!alert) return <blockquote {...props}>{children}</blockquote>;
        const { label, Icon } = ALERT_META[alert];
        return (
          <blockquote className={`markdown-alert markdown-alert-${alert}`}>
            <p className="markdown-alert-title">
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              {label}
            </p>
            {children}
          </blockquote>
        );
      },
      table: ({ children, ...props }: React.ComponentPropsWithoutRef<'table'>) => (
        <div className="overflow-x-auto">
          <table {...props}>{children}</table>
        </div>
      ),
      pre: ({ children }: { children?: ReactNode }) => {
        const codeText = childrenText(children);
        // ReactMarkdown wraps fenced code in <code className="language-xxx">.
        let lang = '';
        const first = Children.toArray(children)[0];
        if (isValidElement(first)) {
          const cls = (first.props as { className?: string }).className ?? '';
          const m = cls.match(/language-(\S+)/);
          if (m) lang = m[1];
        }
        if (lang === 'mermaid') {
          return (
            <div className="kb-markdown-code-block group">
              <div className="flex min-h-9 items-center justify-between gap-2 border-b border-border-soft/70 bg-surface-raised/45 px-2 py-1">
                <span className="rounded-sm px-1.5 py-0.5 type-label text-text-subtle">
                  mermaid
                </span>
                <CopyButton text={codeText} variant="inline" />
              </div>
              <MermaidBlock code={codeText.replace(/\n$/, '')} />
            </div>
          );
        }
        return (
          <div className="kb-markdown-code-block group">
            <div className="flex min-h-9 items-center justify-between gap-2 border-b border-border-soft/70 bg-surface-raised/45 px-2 py-1">
              {lang ? (
                <span className="rounded-sm px-1.5 py-0.5 type-label text-text-subtle">
                  {lang}
                </span>
              ) : (
                <span aria-hidden="true" />
              )}
              <CopyButton text={codeText} variant="inline" />
            </div>
            {/* Syntax-highlight the fenced block with the same Prism pipeline the
                Code view uses, so rendered Markdown matches GitHub instead of
                showing flat monospace. Unknown languages fall back to plain. */}
            <Highlight code={codeText.replace(/\n$/, '')} language={lang || 'text'} theme={themes.github}>
              {({ className, style, tokens, getLineProps, getTokenProps }) => (
                <pre
                  className={`${className} md-code`}
                  style={{ ...style, background: 'transparent', margin: 0 }}
                >
                  {tokens.map((line, i) => (
                    <div key={i} {...getLineProps({ line })}>
                      {line.map((token, key) => (
                        <span key={key} {...getTokenProps({ token })} />
                      ))}
                    </div>
                  ))}
                </pre>
              )}
            </Highlight>
          </div>
        );
      },
    }),
    [headingIdsByLine, links, filePath, titleLine, frontmatter],
  );

  if (error) {
    return (
      <InlineError className="p-6">
        Couldn’t open <span className="type-code">{filePath}</span>: {error.message}
      </InlineError>
    );
  }
  if (loading || !file) {
    return <Empty className="p-6">Loading…</Empty>;
  }

  // HTML reports render as a real page in a sandboxed iframe (scripts run for
  // collapsibles/toggles, but the opaque origin can't touch the web app).
  if (file.kind === 'html') {
    return (
      <div className="flex h-full flex-col">
        {/* Thin toolbar: the in-app iframe sits beside the tree, so offer
            a pop-out to the full-width raw page — the same URL a share-link
            recipient opens. */}
        <OpenInTab href={rawUrl} />
        <iframe
          title={file.name}
          src={rawUrl}
          sandbox="allow-scripts"
          className="min-h-0 w-full flex-1 border-0 bg-white"
        />
      </div>
    );
  }

  if (file.kind === 'image') {
    return (
      <div className="flex h-full flex-col">
        <div className="flex flex-1 items-center justify-center overflow-auto bg-surface-sunken/30 p-6">
          <ImageLightbox src={rawUrl} alt={file.name} />
        </div>
      </div>
    );
  }

  // Video plays in the browser's own player from the raw route. That route
  // answers byte ranges, so a large recording starts at once and seeks without
  // downloading the whole file. `key` gives each file a fresh element.
  if (file.kind === 'video') {
    return (
      <div className="flex h-full flex-col">
        <OpenInTab href={rawUrl} />
        <div className="flex min-h-0 flex-1 items-center justify-center bg-surface-sunken/30 p-6">
          <video
            key={rawUrl}
            src={rawUrl}
            title={file.name}
            controls
            preload="metadata"
            playsInline
            className="max-h-full max-w-full rounded-sm bg-black"
          />
        </div>
      </div>
    );
  }

  // PDF uses the browser's native viewer inside an iframe (same raw-bytes
  // route as HTML/images). No sandbox: sandboxed frames often break the
  // built-in PDF plugin. Open-full-page keeps a shareable escape hatch.
  if (file.kind === 'pdf') {
    return (
      <div className="flex h-full flex-col">
        <OpenInTab href={rawUrl} />
        <iframe
          title={file.name}
          src={rawUrl}
          className="min-h-0 w-full flex-1 border-0 bg-surface-sunken/30"
        />
      </div>
    );
  }

  if (file.truncated) {
    return (
      <div className="p-6 type-ui text-text-muted">
        This file is too large to preview ({formatBytes(file.size)}).{' '}
        <TextLink tone="accent" href={rawUrl} target="_blank" rel="noreferrer">
          Open raw file
        </TextLink>
      </div>
    );
  }

  if (file.kind === 'binary' || file.content === undefined) {
    return (
      <div className="p-6 type-ui text-text-muted">
        This file can’t be previewed ({formatBytes(file.size)}).{' '}
        <TextLink tone="accent" href={rawUrl} target="_blank" rel="noreferrer">
          Download
        </TextLink>
      </div>
    );
  }

  if (file.kind === 'markdown') {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {showAsCode ? (
          // Raw source includes frontmatter, matching what GitHub shows.
          <CodeView body={file.content} language="markdown" />
        ) : (
          <div className="@container relative flex min-h-0 flex-1 flex-col">
          {showTocRail && <DocOutline entries={outline} activeId={activeHeadingId} onOpen={scrollToHash} />}
          <div
            ref={scrollRef}
            onScroll={(event) => scroll?.onChange(event.currentTarget.scrollTop)}
            className="min-h-0 flex-1 overflow-y-auto px-5 pb-24 pt-4 md:px-14 md:pt-8"
          >
            {/* Reading measure: rendered Markdown is a document, so the column
                caps at 1024px and centers in the panel instead of stretching to
                the viewer's width (operator preference 07-12: widened from the
                740px/72ch cap - unbounded lines were hitting 160+ characters on
                wide screens, 1024 keeps a ceiling while using more of the panel).
                Code view stays full-width (source, not prose). When the panel
                itself is wide enough (container query - the tree is resizable,
                so viewport width says nothing), the reclaimed space carries an
                "On this page" rail for long docs. Rail math: 1024 content +
                48 gap + 220 rail = 1292; the @min threshold keeps the same
                80px slack as before. */}
            <div
              className={[
                'mx-auto flex w-full max-w-256 gap-12',
                showTocRail ? '@min-[1372px]:max-w-323' : '',
              ].join(' ')}
            >
              <div className="w-full min-w-0 max-w-256 flex-1">
                {titleLine === undefined && (
                  <>
                    <h1 className="doc-title">{file.title ?? file.name.replace(/\.(md|markdown)$/i, '')}</h1>
                    {frontmatter && <DocProperties entries={frontmatter} />}
                  </>
                )}
                <div className="md-prose">
                  {math.state !== 'loading' && (
                    <ReactMarkdown
                      // Single-dollar math is off: "$5 today and $10" is prose.
                      remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: false }], remarkWrittenLines]}
                      rehypePlugins={[
                        rehypeRaw,
                        rehypeGithubAlerts,
                        [rehypeSanitize, sanitizeSchema],
                        // KaTeX last: it renders trusted markup from the (already
                        // sanitized) LaTeX text, so its output bypasses sanitize.
                        ...(math.state === 'ready' ? [math.plugin] : []),
                      ]}
                      components={markdownComponents}
                    >
                      {renderMarkdownBody}
                    </ReactMarkdown>
                  )}
                </div>
              </div>
              {showTocRail && (
                <nav
                  aria-label="On this page"
                  className="sticky top-0 hidden max-h-[calc(100dvh-7.5rem)] w-55 shrink-0 self-start overflow-y-auto pt-2 @min-[1372px]:block"
                >
                  <OutlineLinks entries={outline} activeId={activeHeadingId} onOpen={scrollToHash} />
                </nav>
              )}
            </div>
          </div>
          </div>
        )}
      </div>
    );
  }

  // json / code / text → syntax-highlighted source.
  const language = file.kind === 'json' ? 'json' : (file.language ?? 'text');
  let body = file.content;
  if (file.kind === 'json') {
    try {
      body = JSON.stringify(JSON.parse(file.content), null, 2);
    } catch {
      // Leave malformed JSON as-is.
    }
  }

  return <CodeView body={body} language={language} />;
}
