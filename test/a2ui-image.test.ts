// @vitest-environment jsdom
/**
 * The harness's own A2UI Image (`nxis-a2ui-image`, src/a2ui/image.ts), drawn in place of `@a2ui/lit`'s basic Image,
 * whose `styleMap` writes a `style` attribute that a strict Content Security Policy blocks.
 *
 * Covered: the element never writes a `style` attribute, on its first render or after a change; `object-fit` follows
 * `fit` through CSSOM, `fill` by default; its `src`, `alt` and classes are the basic Image's for each variant; it
 * takes the basic Image's schema and styles; `mountSurface` draws an Image with it by default, under the basic
 * catalog's id; and the catalog keeps every other basic component and function.
 */
import './helpers/lit-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sleep } from './helpers/lit-dom';
import { mountSurface, stepsKit } from '../src/a2ui/host';
import { IMAGE_TAG, resultsCatalog } from '../src/a2ui/image';
import { emitFigureSurface } from '../src/a2ui/cards';

const { basicCatalog } = stepsKit as any;

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

/** Every setAttribute('style', …) made while `fn` runs. */
async function styleWrites(fn: () => Promise<void>): Promise<string[]> {
  const writes: string[] = [];
  const own = Element.prototype.setAttribute;
  vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name: string, value: string) {
    if (name.toLowerCase() === 'style') writes.push(`${this.tagName.toLowerCase()}: ${value}`);
    return own.call(this, name, value);
  });
  await fn();
  return writes;
}

/** One Image on a surface of its own, with its url and description bound to the data model. */
function imageSurface(props: Record<string, unknown>) {
  return {
    version: 'v1.0',
    createSurface: {
      surfaceId: 'pic',
      catalogId: basicCatalog.id,
      components: [{ id: 'root', component: 'Image', url: '${/url}', description: '${/alt}', ...props }],
      dataModel: { url: 'https://site.example/a.png', alt: 'A pavilion at dusk' },
    },
  };
}

async function draw(props: Record<string, unknown> = {}) {
  const box = document.body.appendChild(document.createElement('div'));
  const m = mountSurface(box, [imageSurface(props) as any])!;
  await sleep(10);
  const find = (): HTMLElement | null => {
    const walk = (root: ParentNode): HTMLElement | null => {
      for (const el of root.querySelectorAll('*')) {
        if (el.tagName.toLowerCase() === IMAGE_TAG) return el as HTMLElement;
        const inner = el.shadowRoot && walk(el.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    return walk(box);
  };
  const el = find();
  const img = () => el?.shadowRoot?.querySelector('img') as HTMLImageElement;
  return { box, m, el, img };
}

describe('nxis-a2ui-image', () => {
  it('draws the basic Image’s <img>, with no style attribute written, and its fit through CSSOM', async () => {
    let got!: Awaited<ReturnType<typeof draw>>;
    const writes = await styleWrites(async () => {
      got = await draw({ fit: 'cover', variant: 'mediumFeature' });
    });
    const img = got.img();
    expect(got.el).not.toBeNull();
    expect(img.getAttribute('src')).toBe('https://site.example/a.png');
    expect(img.getAttribute('alt')).toBe('A pavilion at dusk');
    expect(img.className).toBe('a2ui-image mediumFeature');
    expect(img.style.objectFit).toBe('cover');
    expect(writes).toEqual([]);
  });

  it('control: the library’s basic Image does write one, on its first render', async () => {
    const writes = await styleWrites(async () => {
      mountSurface(document.body.appendChild(document.createElement('div')), [imageSurface({ fit: 'cover' }) as any], undefined, basicCatalog);
      await sleep(10);
    });
    expect(writes).toEqual(['img: object-fit:cover;']);
  });

  it('writes no style attribute after a change either, and keeps its fit', async () => {
    const { m, img } = await draw({ fit: 'contain' });
    const writes = await styleWrites(async () => {
      m.send([{ version: 'v1.0', updateDataModel: { surfaceId: 'pic', path: '/url', value: 'https://site.example/b.png' } } as any]);
      m.send([{ version: 'v1.0', updateDataModel: { surfaceId: 'pic', path: '/alt', value: 'The stage' } } as any]);
      await sleep(10);
    });
    expect(img().getAttribute('src')).toBe('https://site.example/b.png');
    expect(img().getAttribute('alt')).toBe('The stage');
    expect(img().style.objectFit).toBe('contain');
    expect(writes).toEqual([]);
  });

  it('fills by default, and has an empty alt with no description', async () => {
    const box = document.body.appendChild(document.createElement('div'));
    const surface = imageSurface({});
    delete (surface.createSurface.components[0] as any).description;
    mountSurface(box, [surface as any]);
    await sleep(10);
    const el = [...box.querySelectorAll('*')].map((e) => (e.tagName.toLowerCase() === IMAGE_TAG ? e : e.shadowRoot?.querySelector(IMAGE_TAG))).find(Boolean) as HTMLElement;
    const img = el.shadowRoot!.querySelector('img')!;
    expect(img.style.objectFit).toBe('fill');
    expect(img.getAttribute('alt')).toBe('');
    expect(img.className).toBe('a2ui-image');
  });

  it.each(['icon', 'avatar', 'smallFeature', 'mediumFeature', 'largeFeature', 'header'])('takes the %s variant as a class, as the basic Image does', async (variant) => {
    const { img } = await draw({ variant });
    expect(img().className).toBe(`a2ui-image ${variant}`);
  });

  it('takes the basic Image’s schema and its styles, with their --a2ui-image-* properties', () => {
    const catalog = resultsCatalog(stepsKit);
    expect(catalog.components.get('Image').schema).toBe(basicCatalog.components.get('Image').schema);
    const Image = customElements.get(IMAGE_TAG) as any;
    const css = String(Image.styles.cssText);
    for (const v of ['--a2ui-image-border-radius', '--a2ui-image-icon-size', '--a2ui-image-avatar-size', '--a2ui-image-small-feature-size', '--a2ui-image-large-feature-size', '--a2ui-image-header-size']) {
      expect(css).toContain(v);
    }
  });
});

describe('the results catalog', () => {
  it('is the basic catalog’s id, with every other basic component and every basic function', () => {
    const catalog = resultsCatalog(stepsKit);
    expect(catalog).toBe(resultsCatalog(stepsKit));
    expect(catalog.id).toBe(basicCatalog.id);
    expect([...catalog.components.keys()].sort()).toEqual([...basicCatalog.components.keys()].sort());
    for (const [name, c] of basicCatalog.components) {
      if (name === 'Image') expect(catalog.components.get(name).tagName).toBe(IMAGE_TAG);
      else expect(catalog.components.get(name)).toBe(c);
    }
    expect([...catalog.functions.keys()].sort()).toEqual([...basicCatalog.functions.keys()].sort());
    expect(catalog.themeSchema).toBe(basicCatalog.themeSchema);
  });

  it('is what mountSurface draws with by default: a figure’s picture is nxis-a2ui-image, not a2ui-image', async () => {
    const box = document.body.appendChild(document.createElement('div'));
    const messages = emitFigureSurface('The pavilion', { image: { url: 'https://site.example/a.png', alt: 'A pavilion' } } as any, [] as any);
    mountSurface(box, messages);
    await sleep(20);
    const all: Element[] = [];
    const walk = (root: ParentNode) => {
      for (const el of root.querySelectorAll('*')) {
        all.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(box);
    const tags = all.map((e) => e.tagName.toLowerCase());
    expect(tags).toContain(IMAGE_TAG);
    expect(tags).not.toContain('a2ui-image');
  });
});
