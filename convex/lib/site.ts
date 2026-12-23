// The portal's own address, from the SITE_URL setting (Phase 0.5b, Oct 28). Moving the site to a new address is a
// change of that one setting; nothing else in the backend names the host.
export const SITE_DEFAULT = "https://app.wranglerportal.com"; // review. until Oct 28
export const SITE_PREVIEW = "https://preview.wranglerportal.com";
export const SITE = () => (process.env.SITE_URL || SITE_DEFAULT).replace(/\/+$/, "");
export const SITE_SLASH = () => `${SITE()}/`;
export const SITE_HOST = () => new URL(SITE()).host;
/** The product site (wranglerportal.com): where WP for Mac is downloaded (Dec 22). */
export const PRODUCT_SITE = () => (process.env.PRODUCT_SITE_URL || "https://wranglerportal.com").replace(/\/+$/, "");
// The lab's frame-test clip, served by the site itself.
export const LAB_CLIP = () => `${SITE()}/lab/frametest_23976_h264.mp4`;

/** The portal's own address without the scheme (what Stripe registers for Apple Pay, Google Pay and Link). */
export const siteHost = () => new URL(SITE()).hostname;
