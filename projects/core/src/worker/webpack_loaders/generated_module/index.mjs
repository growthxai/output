/**
 * Webpack loader that discards the module source on disk and returns the content given in its options.
 *
 * @this {import('webpack').LoaderContext<{ content: string }>}
 * @returns {string} The generated module source.
 */
export default function loadGeneratedModule() {
  return this.getOptions().content;
}
