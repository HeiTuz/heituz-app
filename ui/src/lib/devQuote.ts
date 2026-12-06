/**
 * Whether a credit price comes from a development price table and not from a server quote. The source names the table: the KIE
 * lane's (`development-policy:<version>`), fal's image table (`fal-price:<version>`) and fal's video table
 * (`fal-video-price:<version>`). The plan dialog and the fal video node's price preview mark such a price as a development quote,
 * so it is never read as what a customer would be charged.
 */
const DEV_QUOTE_PREFIXES = ["development", "fal-price:", "fal-video-price:"] as const;

export const isDevQuoteSource = (source: string): boolean => DEV_QUOTE_PREFIXES.some((prefix) => source.startsWith(prefix));
