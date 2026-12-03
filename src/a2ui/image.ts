/**
 * The harness's own A2UI Image, and the catalog that draws with it.
 *
 * `@a2ui/lit`'s basic Image binds `style=${styleMap({ objectFit })}` on its `<img>`, and Lit's `styleMap` writes its
 * first render as a `style` attribute, which a Content Security Policy without `'unsafe-inline'` for styles blocks:
 * a picture then shows with the default fit (`fill`), stretched. `nxis-a2ui-image` draws the same `<img>` (`src`,
 * `alt`, the classes `a2ui-image` and the variant) with the basic Image's schema and styles, and sets `object-fit`
 * through CSSOM once it is in the DOM, so it writes no `style` attribute.
 *
 * {@link resultsCatalog} is the basic catalog with that Image in place of the library's, under the basic catalog's
 * own id, so every message that names the basic catalog draws with it. The steps catalog (src/a2ui/steps-catalog.ts)
 * offers no Image, so it needs none.
 *
 * @module
 */
import type { StepsKit } from './steps-catalog.js';

/** The element's tag. */
export const IMAGE_TAG = 'nxis-a2ui-image';

/**
 * The basic Image's styles (`@a2ui/lit` 0.10.4, `catalogs/basic/components/Image.js`), with its tag for this one's.
 * The `--a2ui-image-*` properties size and round it as they do the library's.
 */
const IMAGE_CSS = `
    img {
      display: block;
      width: 100%;
      height: auto;
      border-radius: var(--a2ui-image-border-radius, 0);
    }
    :is(:host(.icon), ${IMAGE_TAG}.icon),
    img.icon {
      width: var(--a2ui-image-icon-size, 24px);
      height: var(--a2ui-image-icon-size, 24px);
    }
    img.avatar {
      width: var(--a2ui-image-avatar-size, 40px);
      height: var(--a2ui-image-avatar-size, 40px);
      border-radius: 50%;
    }
    :is(:host(.smallFeature), ${IMAGE_TAG}.smallFeature),
    img.smallFeature {
      max-width: var(--a2ui-image-small-feature-size, 100px);
    }
    :is(:host(.largeFeature), ${IMAGE_TAG}.largeFeature),
    img.largeFeature {
      max-height: var(--a2ui-image-large-feature-size, 400px);
    }
    :is(:host(.header), ${IMAGE_TAG}.header),
    img.header {
      height: var(--a2ui-image-header-size, 200px);
      object-fit: cover;
    }
`;

type Kit = Pick<StepsKit, 'A2uiLitElement' | 'A2uiController' | 'Catalog' | 'basicCatalog' | 'html' | 'nothing' | 'unsafeCSS'>;

let built: any = null;

/**
 * The basic catalog with the harness's Image, built once from `kit`: the same id, the same other components, and the
 * same functions and theme.
 */
export function resultsCatalog(kit: Kit): any {
  if (built) return built;
  const { A2uiLitElement, A2uiController, Catalog, basicCatalog, html, nothing, unsafeCSS } = kit;
  const api = { name: 'Image', tagName: IMAGE_TAG, schema: basicCatalog.components.get('Image').schema };

  class Image extends A2uiLitElement {
    static styles = unsafeCSS(IMAGE_CSS);
    createController() {
      return new A2uiController(this, api);
    }
    render() {
      const p = this.controller?.props;
      if (!p) return nothing;
      return html`<img src=${p.url} alt=${p.description || ''} class=${p.variant ? `a2ui-image ${p.variant}` : 'a2ui-image'} />`;
    }
    updated(changed: unknown) {
      super.updated?.(changed);
      const img = this.renderRoot?.querySelector('img') as HTMLImageElement | null;
      if (img) img.style.objectFit = this.controller?.props?.fit || 'fill';
    }
  }
  // Another copy of the harness on the page may have defined it: theirs draws the same.
  if (!customElements.get(IMAGE_TAG)) customElements.define(IMAGE_TAG, Image as unknown as CustomElementConstructor);

  const components = [...basicCatalog.components.values()].map((c: any) => (c.name === 'Image' ? api : c));
  built = new Catalog(basicCatalog.id, components, [...basicCatalog.functions.values()], basicCatalog.themeSchema);
  return built;
}
