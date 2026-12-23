import { billingWebhook } from "./wpBilling";
import { httpRouter } from "convex/server";
import { metaHook } from "./social";
import { auth } from "./auth";
import { post as portalMcpPost, other as portalMcpOther } from "./portalMcp";
import { callback as dropboxCallback, webhookNotify, webhookVerify } from "./dropbox";
import { feed as registerFeed } from "./register";
import { stop as emailStop } from "./emails";
import { stopPage as blastStop } from "./mktPeople";
import { events as blastEvents } from "./mktThreads";
import { og } from "./og";
import { respond as quoteRespond } from "./quotes";
import { respond as proposalRespond } from "./proposals";
import { api as wsApi, preflight as wsPreflight } from "./signing";
import { callback as calendarCallback } from "./calendar";
import { callback as zoomCallback } from "./zoom";
import { chunk as uploadChunk, chunkPreflight as uploadChunkPreflight } from "./fileRequests";
import { verifyHttp as wsVerify } from "./signDone";
import { callback as wsDropboxCallback } from "./wsArchive";
import { connectWebhook } from "./payments";
import { webflow as webflowLeads } from "./leads";
import { agentHttp as siteWatchAgent } from "./siteWatch";
import { pdfRoute as briefingPdf } from "./briefings";
import { chunk as deliveryChunk, chunkPreflight as deliveryChunkPreflight } from "./deliveryMedia";
import { route as fileTicket, linkRoute as fileLinkRoute } from "./fileTickets";
import { adminHttp as demoAdmin } from "./demo";
import { upload as demoAsset } from "./demoAssets";

const http = httpRouter();
auth.addHttpRoutes(http);

// Phase 8f (Heston, Nov 19): the old Review (/mcp) and Sign (/ws-mcp) connectors are gone; Claude connects only
// through the one Wrangler Portal connector at /portal-mcp.

// Phase 8a: the one Wrangler Portal connector, with the business owner's keys (wp_…).
for (const method of ["POST", "GET", "DELETE"] as const) {
  const handler = method === "POST" ? portalMcpPost : portalMcpOther;
  http.route({ path: "/portal-mcp", method, handler });
  http.route({ pathPrefix: "/portal-mcp/", method, handler });
}

// Dropbox: the Connect Dropbox return address, and the webhook (GET = one-time check, POST = "something changed").
http.route({ path: "/dropbox/callback", method: "GET", handler: dropboxCallback });
http.route({ path: "/dropbox/webhook", method: "GET", handler: webhookVerify });
http.route({ path: "/dropbox/webhook", method: "POST", handler: webhookNotify });

// The register's read-only feed for the Google Sheet copy (Phase R2).
http.route({ path: "/register-feed", method: "GET", handler: registerFeed });

// Emails (C4): the "stop these emails" link.
// C8: link previews for share links (JSON tags and the picture), asked for by the Cloudflare Worker and by chat apps.
http.route({ pathPrefix: "/og/", method: "GET", handler: og });

// Wrangler Sign (S2): the signing page's requests (sign.wranglerportal.com → POST /ws/<op>).
http.route({ pathPrefix: "/ws/", method: "POST", handler: wsApi });
http.route({ pathPrefix: "/ws/", method: "OPTIONS", handler: wsPreflight });
// S3: the public "is this a real signed copy?" check (a hash in, the document's name out), and the archive's Dropbox.
http.route({ path: "/ws-verify", method: "POST", handler: wsVerify });
http.route({ path: "/ws-verify", method: "OPTIONS", handler: wsPreflight });
http.route({ path: "/ws-dropbox/callback", method: "GET", handler: wsDropboxCallback });


// Phase 2 Part B: Stripe Connect events (account changes now; invoices and payments next).
http.route({ path: "/stripe/connect", method: "POST", handler: connectWebhook });
http.route({ path: "/stripe/billing", method: "POST", handler: billingWebhook }); // MT5 step 4: WP's own plans
// Phase 3: leads from the website's quote form (off until WEBFLOW_WEBHOOK_SECRET is set).
http.route({ path: "/leads/webflow", method: "POST", handler: webflowLeads });
// Phase 3b: accepting or declining a quote on /q/<token> (no account; recorded with name, time, IP and device).
http.route({ path: "/q-respond", method: "POST", handler: quoteRespond });
http.route({ path: "/q-respond", method: "OPTIONS", handler: wsPreflight });
// Phase 3b: the same for a proposal on /p/<token> (D73, D86).
http.route({ path: "/p-respond", method: "POST", handler: proposalRespond });
http.route({ path: "/p-respond", method: "OPTIONS", handler: wsPreflight });
// Phase 4: Google Calendar sign-in (Settings › Calendar).
http.route({ path: "/calendar/callback", method: "GET", handler: calendarCallback });
http.route({ path: "/zoom/callback", method: "GET", handler: zoomCallback }); // C-047
http.route({ pathPrefix: "/social/instagram/", method: "POST", handler: metaHook }); // MK4: WP was removed in Instagram, signed by Meta with that business's own app secret
// Phase 4: big files for a file request, in pieces (fileRequests.ts).
http.route({ path: "/upload/chunk", method: "POST", handler: uploadChunk });
http.route({ path: "/upload/chunk", method: "OPTIONS", handler: uploadChunkPreflight });
// C-096 (Dec 22): the same for a file going into a delivery (deliveryMedia.ts).
http.route({ path: "/upload/delivery", method: "POST", handler: deliveryChunk });
http.route({ path: "/upload/delivery", method: "OPTIONS", handler: deliveryChunkPreflight });
// D147 (Nov 4): a shared briefing's PDF by its link (/b/<token> shows it); off when the link is turned off.
http.route({ pathPrefix: "/b-pdf/", method: "GET", handler: briefingPdf });
http.route({ pathPrefix: "/f/", method: "GET", handler: fileTicket }); // second 5e review: W-9s, through a 10-minute ticket
http.route({ pathPrefix: "/fl/", method: "GET", handler: fileLinkRoute }); // Phase 6 sweep M1: shared files, through a signed 10-20 minute link
http.route({ path: "/email/stop", method: "GET", handler: emailStop });
http.route({ path: "/email/stop", method: "POST", handler: emailStop });
// Marketing › Threads: the unsubscribe link in every email blast, and what came back (bounces, spam complaints; signed).
http.route({ path: "/blast/stop", method: "GET", handler: blastStop });
http.route({ path: "/blast/stop", method: "POST", handler: blastStop });
http.route({ path: "/blast/events", method: "POST", handler: blastEvents });
// Phase 5c (Nov 3): the site-watch agent's door (key-locked; Site watch's own list only).
http.route({ path: "/site-watch", method: "POST", handler: siteWatchAgent });

// D212 (Dec 4): the live /admin › Demos talks to the demo deployment here (DEMO_MODE only; a shared secret).
http.route({ path: "/demo-admin", method: "POST", handler: demoAdmin });
http.route({ path: "/demo-asset", method: "POST", handler: demoAsset });

export default http;
