/*
  Sorted collections, in-stock products first (sections/main-collection-product-grid.liquid).

  When a shopper picks a sort other than the collection's default (price, date, ...) and has not chosen the
  Availability filter, the section marks its grid with data-stock-first plus the in-stock count (data-sf-in), the
  virtual page (data-sf-page) and the page size (data-sf-size). The server rendered that page from the plain sorted
  list, which mixes sold-out products in. This script swaps each product card for the one at the same position of
  the continuous list "in stock, then sold out" (both in the shopper's sort), fetched through the Section Rendering
  API with filter.v.availability=1 / =0. The total, the product count text, page links and "Show more" stay the
  server's: the merged list has the same length, so only which card sits where changes.

  StockFirst.apply(root, url) handles a live container (first load, facets.js re-renders) or a parsed document
  (collection-load-more.js, before its cards go in). Without JS, or if a fetch fails, the plain sorted page shows.
*/
(() => {
  if (window.StockFirst) return;

  const AVAILABILITY_PARAM = 'filter.v.availability';
  const sourceCache = new Map();
  const running = new WeakSet();

  // Which slices of which source pages make up positions [offset, offset + count) of "in stock, then sold out"
  function sourceParts(offset, count, inStockCount, pageSize) {
    const parts = [];
    const addRange = (availability, start, end) => {
      for (let index = Math.floor(start / pageSize); index * pageSize < end; index++) {
        const pageStart = index * pageSize;
        parts.push({
          availability,
          page: index + 1,
          from: Math.max(start, pageStart) - pageStart,
          to: Math.min(end, pageStart + pageSize) - pageStart,
        });
      }
    };
    const end = offset + count;
    if (offset < inStockCount) addRange('1', offset, Math.min(end, inStockCount));
    if (end > inStockCount) addRange('0', Math.max(offset, inStockCount) - inStockCount, end - inStockCount);
    return parts;
  }

  function productItems(root) {
    return Array.from(root.querySelectorAll('#product-grid > li.grid__item')).filter(
      (item) => !item.classList.contains('help-card-strip')
    );
  }

  function fetchSource(baseUrl, sectionId, availability, page) {
    const url = new URL(baseUrl, window.location.origin);
    url.searchParams.delete('page');
    url.searchParams.delete('section_id');
    url.searchParams.set(AVAILABILITY_PARAM, availability);
    if (page > 1) url.searchParams.set('page', page);
    const pageUrl = url.toString();
    url.searchParams.set('section_id', sectionId);
    const key = url.toString();
    if (!sourceCache.has(key)) {
      // The section alone is the light request; a theme preview that can't render sections gets the whole page
      const request = fetch(key)
        .then((response) => (response.ok ? response : fetch(pageUrl)))
        .then((response) => {
          if (!response.ok) throw new Error(`Stock-first source ${response.status}`);
          return response.text();
        })
        .then((text) => productItems(new DOMParser().parseFromString(text, 'text/html')).map((item) => item.innerHTML))
        .catch((error) => {
          sourceCache.delete(key);
          throw error;
        });
      sourceCache.set(key, request);
    }
    return sourceCache.get(key);
  }

  async function apply(root, url) {
    const holder = root && root.querySelector('.collection[data-stock-first]');
    if (!holder || holder.dataset.stockFirst === 'done' || running.has(holder)) return;
    running.add(holder);
    holder.dataset.stockFirst = 'pending';
    try {
      const grid = holder.querySelector('#product-grid');
      const items = productItems(holder);
      const inStockCount = Number(holder.dataset.sfIn);
      const page = Number(holder.dataset.sfPage) || 1;
      const pageSize = Number(holder.dataset.sfSize);
      if (!grid || !items.length || !pageSize) return;

      const parts = sourceParts((page - 1) * pageSize, items.length, inStockCount, pageSize);
      const sources = await Promise.all(
        parts.map((part) => fetchSource(url, grid.dataset.id, part.availability, part.page))
      );
      const merged = parts.flatMap((part, index) => sources[index].slice(part.from, part.to));
      // Counts moved between renders (stock changed): keep the server's page rather than show a broken one
      if (merged.length !== items.length) throw new Error('Stock-first: product count changed');

      items.forEach((item, index) => {
        item.innerHTML = merged[index];
      });
      if (page === 1) {
        items.slice(0, 2).forEach((item) => {
          item.querySelectorAll('img[loading="lazy"]').forEach((image) => {
            image.loading = 'eager';
          });
        });
      }
    } catch (error) {
      console.warn(error);
    } finally {
      holder.dataset.stockFirst = 'done';
      running.delete(holder);
    }
  }

  const container = document.getElementById('ProductGridContainer');
  // ready: settles once the first page's cards are in place (Back to a clicked card waits for it)
  const ready = container ? apply(container, window.location.href) : Promise.resolve();

  window.StockFirst = { apply, sourceParts, ready };
})();
