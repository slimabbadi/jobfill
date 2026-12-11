declare module 'html-to-text' {
  export function compile(options: {
    wordwrap: false | number;
    limits: { maxDepth: number };
    selectors: Array<
      | { selector: string; format: 'skip' }
      | { selector: string; options: { ignoreHref?: boolean; hideLinkHrefIfSameAsText?: boolean; linkBrackets?: [string, string] } }
    >;
  }): (html: string) => string;
}
