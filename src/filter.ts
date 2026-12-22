import micromatch from 'micromatch';

/** URLs on the host of baseUrl whose path and query match include and not exclude. */
export function filterURLs(urls: string[], baseUrl: string, include: string[], exclude: string[]): string[] {
  return urls.filter((url) => {
    // Convert URL to path for pattern matching; a sitemap entry that is not an absolute URL cannot be tested.
    let urlObj: URL;
    try {
      urlObj = new URL(url);
    } catch {
      return false;
    }
    const path = urlObj.pathname + urlObj.search;

    // Filter URLs that don't match the reference URL domain
    const baseObj = new URL(baseUrl);
    if (urlObj.hostname !== baseObj.hostname) {
      return false;
    }

    // Also match against full URL for more flexibility
    const fullUrl = url;

    // Check if excluded
    if (exclude.length > 0) {
      if (micromatch.isMatch(path, exclude, {bash: true})) {
        return false;
      }
    }

    // Check if included
    if (include.length > 0) {
      return micromatch.isMatch(path, include, {bash: true});
    }

    return true;
  });
}
