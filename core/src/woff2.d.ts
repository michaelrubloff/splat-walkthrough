/** A font file: the bundler gives its address (a file beside the page in Remotion, a data: URL in the other pages). */
declare module "*.woff2" {
  const url: string;
  export default url;
}
