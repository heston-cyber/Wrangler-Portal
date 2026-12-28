import { setSentryUser } from "./lib/sentry";
import { clearTrail } from "./lib/trail"; // the breadcrumb's names too
import { clearFinished } from "./lib/downloads"; // signed out: finished file names don't wait for the next person at this Mac
import { useDeviceCheckIn } from "./modules/security/Security";
import { NotificationsPage, useAlertsHere } from "./modules/bell/Bell";
import { ConfirmPage } from "./modules/connector/Confirm";
import { registerWorker } from "./lib/push";
import { AskAgain, NotAllowedBoundary } from "./ErrorBoundary";
import { PausedHome } from "./shell/Paused";
import { canOpen, type Perms } from "./lib/teamAccess";
import { useConvexAuth, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { api } from "../convex/_generated/api";
import { useLocation, Moved } from "./lib/router";
import SignIn, { SystemPage } from "./shell/SignIn";
import { SIGNUP_PATH } from "./lib/signupPath";
import { Button } from "./ui/wp";
import ClientHome from "./modules/clients/ClientHome";
import ClientInbox from "./modules/clients/ClientInbox";
import ClientDocuments, { type DocTab } from "./modules/clients/ClientDocuments";
import ClientReview from "./modules/clients/ClientReview";
import ClientProject, { type ClientProjectTab } from "./modules/projects/ClientProject";
import { ClientShootPage } from "./modules/projects/Shoots";
import { ClientRequestPage } from "./modules/projects/Requests";
import { ClientBriefPage } from "./modules/projects/Brief";
import { ClientTestimonialPage } from "./modules/clients/Testimonials";
import { ClientSidePrompt, InviteCards, UnderCover, usePlaceGate } from "./shell/Places";
import ClientSettings from "./modules/clients/ClientSettings";
import Home from "./modules/review/Home";
import OwnerHome from "./modules/home/OwnerHome";
import ClientsPage from "./modules/clients/ClientsPage";
import ClientPage, { type ClientTab } from "./modules/clients/ClientPage";
import PostNote from "./modules/sent/PostNote";
import SentPage, { SentNote } from "./modules/sent/SentPage";
import Projects from "./modules/review/Projects";
import ProjectPage, { type ProjectTab } from "./modules/projects/ProjectPage";
import ActivityPage from "./modules/review/ActivityPage";
import Settings from "./modules/settings/Settings";
import VideoPage from "./modules/review/VideoPage";
import SharePage from "./modules/review/SharePage";
import { Suspense, useEffect } from "react";
import { lazy } from "./lib/lazy";
import { MorePage, Shell } from "./shell/Shell";
import type { ShootTab } from "./modules/production/ShootPage";
import { UploadProvider } from "./shell/UploadDialog";
import type { Id } from "../convex/_generated/dataModel";
import { DemoBar, DemoSignedOut, DemoWelcome, isDemoSite } from "./modules/demo/Demo";
import { AppHandoff } from "./modules/app/AppHandoff";
import { clearUnread, useDesktopBridge } from "./lib/desktop";
import { keepsPage, useDeviceSetup } from "./lib/deviceSetup";
import DeviceSetup from "./shell/DeviceSetup";
import { ResetNotice, SettingUp, StepPage, StopReset, TwoStepNotice, useSettingUp } from "./modules/security/TwoStep";
import { StepUpHost } from "./ui/StepUp";
import { MARKETING_LIVE, marketingLive } from "./modules/marketing/live";

// Payments (Phase 2 Part B): its own chunk.
const InvoicesPage = lazy(() => import("./modules/payments/InvoicesPage"));
const PlatformAdmin = lazy(() => import("./modules/platform/Admin"));
const WillPage = lazy(() => import("./modules/will/WillPage")); // Nov 22: the hidden will walkthrough (no sign-in, no server calls)
const Setup = lazy(() => import("./modules/setup/Setup"));
const ClientWelcome = lazy(() => import("./modules/onboard/ClientOnboard").then((m) => ({ default: m.ClientWelcome })));
const InvoiceEditor = lazy(() => import("./modules/payments/InvoiceEditor"));
const InvoiceDetail = lazy(() => import("./modules/payments/InvoiceDetail"));
const PaymentsOverview = lazy(() => import("./modules/payments/PaymentsOverview"));
const ReportsPage = lazy(() => import("./modules/payments/ReportsPage")); // Phase 5e step 5
const PlansPage = lazy(() => import("./modules/payments/PlansPage"));
const ProductsPage = lazy(() => import("./modules/payments/ProductsPage")); // Nov 21: the Stripe product library
const ProductEditor = lazy(() => import("./modules/payments/ProductsPage").then((m) => ({ default: m.ProductEditor })));
// Phase 3: the CRM (Clients › Pipeline · Companies · Follow-ups), estimates and contacts.
const Pipeline = lazy(() => import("./modules/crm/Pipeline"));
const DealPage = lazy(() => import("./modules/crm/DealPage"));
const FollowUps = lazy(() => import("./modules/crm/FollowUps"));
const TestimonialsPage = lazy(() => import("./modules/clients/Testimonials"));
const EstimatePage = lazy(() => import("./modules/crm/EstimatePage"));
const ContactPage = lazy(() => import("./modules/crm/ContactPage"));
const SubscriptionsPage = lazy(() => import("./modules/payments/SubscriptionsPage"));
const StartSubscription = lazy(() => import("./modules/payments/SubscriptionsPage").then((m) => ({ default: m.StartSubscription })));
const SubscriptionDetail = lazy(() => import("./modules/payments/SubscriptionsPage").then((m) => ({ default: m.SubscriptionDetail })));
const ClientSubscription = lazy(() => import("./modules/payments/ClientSubscription"));
const ClientSubscriptions = lazy(() => import("./modules/payments/ClientSubscription").then((m) => ({ default: m.ClientSubscriptions })));
const PlanEditor = lazy(() => import("./modules/payments/PlansPage").then((m) => ({ default: m.PlanEditor })));
const ClientInvoice = lazy(() => import("./modules/payments/ClientInvoice"));
// Phase 3b: Quick quotes (Payments › Quotes) and the no-account quote page /q/<token> (D81).
const QuotesPage = lazy(() => import("./modules/payments/Quotes"));
const QuoteEditor = lazy(() => import("./modules/payments/Quotes").then((m) => ({ default: m.QuoteEditor })));
const QuoteDetail = lazy(() => import("./modules/payments/Quotes").then((m) => ({ default: m.QuoteDetail })));
const ClientQuote = lazy(() => import("./modules/payments/ClientQuote"));
const ClientInvoices = lazy(() => import("./modules/payments/ClientInvoices"));
// Phase 3b: Proposals (D69) in their own chunk with the builder, and the no-account proposal page /p/<token> (D73).
const ProposalsPage = lazy(() => import("./modules/proposals/Proposals"));
const NewProposal = lazy(() => import("./modules/proposals/Proposals").then((m) => ({ default: m.NewProposal })));
const ProposalTemplates = lazy(() => import("./modules/proposals/Proposals").then((m) => ({ default: m.ProposalTemplates })));
const ProposalBuilder = lazy(() => import("./modules/proposals/Proposals").then((m) => ({ default: m.ProposalBuilder })));
const ClientProposal = lazy(() => import("./modules/proposals/ClientProposal"));
// D147: a briefing's no-login page /b/<token> (email 58, or a copied link).
const BriefingLink = lazy(() => import("./modules/vendors/BriefingLink"));
const CallBookingPage = lazy(() => import("./modules/calls/Calls").then((m) => ({ default: m.BookingPage }))); // Phase 5d step 1
const OwnerMessages = lazy(() => import("./modules/messages/Messages").then((m) => ({ default: m.OwnerMessages }))); // Phase 5d step 2
const ClientMessages = lazy(() => import("./modules/messages/Messages").then((m) => ({ default: m.ClientMessages })));
const LeadMessages = lazy(() => import("./modules/messages/Messages").then((m) => ({ default: m.LeadMessages })));
const CallPage = lazy(() => import("./modules/calls/Calls").then((m) => ({ default: m.CallPage })));
// Phase 3c: Vendors (D95: its own layer).
const VendorsPage = lazy(() => import("./modules/vendors/Vendors"));
// Phase 5b: Production (D126).
const ClientsOverview = lazy(() => import("./modules/overviews/Overviews").then((m) => ({ default: m.ClientsOverview })));
const ReviewOverview = lazy(() => import("./modules/overviews/Overviews").then((m) => ({ default: m.ReviewOverview })));
const DocsOverview = lazy(() => import("./modules/overviews/Overviews").then((m) => ({ default: m.DocsOverview })));
const ProposalsOverview = lazy(() => import("./modules/overviews/Overviews").then((m) => ({ default: m.ProposalsOverview })));
const VendorsOverview = lazy(() => import("./modules/overviews/Overviews").then((m) => ({ default: m.VendorsOverview })));
const ProductionTools = lazy(() => import("./modules/looks/ToolsHome"));
const PreProLanding = lazy(() => import("./modules/landing/Landing").then((m) => ({ default: m.PreProLanding }))); // Phase 9 (D240)
const SalesLanding = lazy(() => import("./modules/landing/Landing").then((m) => ({ default: m.SalesLanding })));
const FinancesLanding = lazy(() => import("./modules/landing/Landing").then((m) => ({ default: m.FinancesLanding })));
const MarketingLanding = lazy(() => import("./modules/landing/Landing").then((m) => ({ default: m.MarketingLanding })));
const MarketingSoon = lazy(() => import("./modules/landing/Landing").then((m) => ({ default: m.MarketingSoon })));
const BudgetPages = lazy(() => import("./modules/budget/Budget")); // D241
const ProductionOverview = lazy(() => import("./modules/production/Production"));
const ProductionStage = lazy(() => import("./modules/production/Production").then((m) => ({ default: m.ProductionStage })));
const ProductionShoots = lazy(() => import("./modules/production/Production").then((m) => ({ default: m.ProductionShoots })));
// Phase 5b step 3: call sheets (the owner's pages), and the readers' page on the client side.
const CallSheetsPage = lazy(() => import("./modules/production/CallSheets"));
const ShotChecklistPage = lazy(() => import("./modules/production/ShotChecklist"));
const ShotListsPage = lazy(() => import("./modules/production/ShotLists"));
const ShotListEditor = lazy(() => import("./modules/production/ShotLists").then((m) => ({ default: m.ShotListEditor })));
const ProjectsHub = lazy(() => import("./modules/projects/Homes")); // Nov 16: How everything connects
const ShootPage = lazy(() => import("./modules/production/ShootPage")); // 5i (D203)
const ReleaseSigning = lazy(() => import("./modules/production/ShootPage").then((m) => ({ default: m.ReleaseSigning })));
const PackingListsPage = lazy(() => import("./modules/production/Packing")); // 5j
const PackingListEditor = lazy(() => import("./modules/production/Packing").then((m) => ({ default: m.PackingListEditor })));
const LocationsPage = lazy(() => import("./modules/production/Places")); // 5k
// 5l: Creative planning (Overview, Docs, Brand kits; Canvas and mood boards) and its no-account share pages.
const CreativeOverview = lazy(() => import("./modules/creative/Creative").then((m) => ({ default: m.CreativeOverview })));
const CreativeDocs = lazy(() => import("./modules/creative/Creative").then((m) => ({ default: m.CreativeDocs })));
const CreativeDocPage = lazy(() => import("./modules/creative/Creative").then((m) => ({ default: m.CreativeDocPage })));
const BrandKits = lazy(() => import("./modules/creative/Creative").then((m) => ({ default: m.BrandKits })));
const KitPage = lazy(() => import("./modules/creative/Creative").then((m) => ({ default: m.KitPage })));
const SharedCreativeDoc = lazy(() => import("./modules/creative/Creative").then((m) => ({ default: m.SharedCreativeDoc })));
const SharedPacket = lazy(() => import("./modules/marketing/packets/SharedPacket")); // Marketing › Packets: /pk/<token>
const SharedKit = lazy(() => import("./modules/creative/Creative").then((m) => ({ default: m.SharedKit })));
const OwnerDelivery = lazy(() => import("./modules/delivery/Delivery").then((m) => ({ default: m.OwnerDelivery }))); // 5n Delivery
const ClientDelivery = lazy(() => import("./modules/delivery/Delivery").then((m) => ({ default: m.ClientDelivery })));
const SharedDelivery = lazy(() => import("./modules/delivery/Delivery").then((m) => ({ default: m.SharedDelivery })));
const MyTasks = lazy(() => import("./modules/work/Work").then((m) => ({ default: m.MyTasks }))); // 5m Work
const AllTasks = lazy(() => import("./modules/work/Work").then((m) => ({ default: m.AllTasks })));
const TodoLists = lazy(() => import("./modules/work/Work").then((m) => ({ default: m.TodoLists })));
const MeetingsPage = lazy(() => import("./modules/work/Meetings").then((m) => ({ default: m.MeetingsPage }))); // WP Meetings (M2)
const NotesPage = lazy(() => import("./modules/work/Notes").then((m) => ({ default: m.NotesPage }))); // WP Notes (M1)
const WorkTemplates = lazy(() => import("./modules/work/Work").then((m) => ({ default: m.Templates })));
const CanvasList = lazy(() => import("./modules/creative/Canvas").then((m) => ({ default: m.CanvasList })));
const CanvasPage = lazy(() => import("./modules/creative/Canvas").then((m) => ({ default: m.CanvasPage })));
const SharedCanvas = lazy(() => import("./modules/creative/Canvas").then((m) => ({ default: m.SharedCanvas })));
const Pictures = lazy(() => import("./modules/pictures/Pictures")); // C-153
const Looks = lazy(() => import("./modules/looks/Looks")); // C-166
const RecipeEditor = lazy(() => import("./modules/looks/RecipeEditor"));
const SunPage = lazy(() => import("./modules/sunplanner/SunPage")); // C-168
const PlacePage = lazy(() => import("./modules/production/Places").then((m) => ({ default: m.PlacePage })));
const NotAttached = lazy(() => import("./modules/projects/Homes").then((m) => ({ default: m.NotAttached })));
const GearPage = lazy(() => import("./modules/production/Gear")); // Phase 5d step 3
const GearItem = lazy(() => import("./modules/production/Gear").then((m) => ({ default: m.GearItem })));
const CalendarPage = lazy(() => import("./modules/production/Calendar")); // Phase 5b step 5
const NewCallSheet = lazy(() => import("./modules/production/CallSheets").then((m) => ({ default: m.NewCallSheet })));
const CallSheetQuestions = lazy(() => import("./modules/production/CallSheets").then((m) => ({ default: m.CallSheetQuestions })));
const CallSheetEditor = lazy(() => import("./modules/production/CallSheets").then((m) => ({ default: m.CallSheetEditor })));
const CallSheetTemplate = lazy(() => import("./modules/production/CallSheets").then((m) => ({ default: m.CallSheetTemplate })));
const CallSheetDetail = lazy(() => import("./modules/production/CallSheets").then((m) => ({ default: m.CallSheetDetail })));
// Phase 5b step 4 (D127): call-sheet guests, signed in or out (their link, the code, their sheets).
const GuestApp = lazy(() => import("./modules/guest/GuestApp"));
const ClientCallSheetPage = lazy(() => import("./modules/production/CallSheetRead").then((m) => ({ default: m.ClientCallSheetPage })));
const VendorPage = lazy(() => import("./modules/vendors/Vendors").then((m) => ({ default: m.VendorPage })));
const BookingsPage = lazy(() => import("./modules/vendors/Bookings"));
const VendorPaymentsPage = lazy(() => import("./modules/vendors/Payments"));
const VendorInvoicePage = lazy(() => import("./modules/vendors/Payments").then((m) => ({ default: m.VendorInvoicePage })));
const BookingPage = lazy(() => import("./modules/vendors/Bookings").then((m) => ({ default: m.BookingPage })));
const BriefingsPage = lazy(() => import("./modules/vendors/Briefings"));
const VendorApp = lazy(() => import("./modules/vendor/VendorApp"));
const BriefingBuilder = lazy(() => import("./modules/vendors/Briefings").then((m) => ({ default: m.BriefingBuilder })));
const BriefingTemplateBuilder = lazy(() => import("./modules/vendors/Briefings").then((m) => ({ default: m.BriefingTemplateBuilder })));
const QuestionnaireEditor = lazy(() => import("./modules/proposals/Questionnaire").then((m) => ({ default: m.QuestionnaireEditor })));
const QuestionnaireRunner = lazy(() => import("./modules/proposals/Questionnaire").then((m) => ({ default: m.QuestionnaireRunner })));
// Wrangler Sign (S1): its own chunk, so pdf.js only loads on those pages.
const SignHome = lazy(() => import("./modules/docs/pages/SignHome"));
const SignDocs = lazy(() => import("./modules/docs/pages/SignDocs"));
const SignNew = lazy(() => import("./modules/docs/pages/SignNew"));
const SignTemplates = lazy(() => import("./modules/docs/pages/SignTemplates"));
const Builder = lazy(() => import("./modules/docs/builder/Builder"));
const HelpScreen = lazy(() => import("./modules/help/Help").then((m) => ({ default: m.HelpScreen }))); // Phase 5d step 4
const SignDoc = lazy(() => import("./modules/docs/pages/SignDoc"));
const SignSignature = lazy(() => import("./modules/docs/pages/SignSignature"));
// S2: the client's signing page. sign.wranglerportal.com/<token>, or /x/<token> on any host (a fallback).
const JoinTeam = lazy(() => import("./modules/team/JoinTeam")); // Phase 5e: /team/join/<token>
const TeamHome = lazy(() => import("./modules/team/TeamPages").then((m) => ({ default: m.TeamHome }))); // Phase 5e
const NoAccess = lazy(() => import("./modules/team/TeamPages").then((m) => ({ default: m.NoAccess })));
const DeleteAccountPage = lazy(() => import("./modules/account/DeleteAccount").then((m) => ({ default: m.DeleteAccountPage }))); // Dec 16: Delete my account
const AccountDeleted = lazy(() => import("./modules/account/DeleteAccount").then((m) => ({ default: m.AccountDeleted })));
const TeamAccount = lazy(() => import("./modules/team/TeamPages").then((m) => ({ default: m.TeamAccount })));
const SignerApp = lazy(() => import("./modules/docs/signer/SignerApp"));
const CopyPage = lazy(() => import("./modules/docs/signer/CopyPage")); // D160: copied on a contract
const VerifyPage = lazy(() => import("./modules/docs/signer/VerifyPage"));
// Dev only: the component page (never part of the live build).
const KIT_ON = import.meta.env.DEV || import.meta.env.VITE_KIT === "1";
const SignUpPage = lazy(() => import("./shell/SignUp")); // MT4
const Kit = KIT_ON ? lazy(() => import("./dev/Kit")) : null;
const KitApp = KIT_ON ? lazy(() => import("./dev/KitApp")) : null;
// ?kit=owner or ?kit=client: the real pages with sample data (dev only); ?kit=off ends it.
// Phone pass (Nov 4): also ?kit=guest (a signed-in call-sheet guest), ?kit=guestout (the same, signed out), ?kit=empty (an
// owner with nothing yet) and ?kit=loading (an owner whose queries never answer, so every page shows its loading state).
const KIT_SIDES = ["owner", "client", "vendor", "guest", "guestout", "empty", "loading"] as const;
type KitSide = (typeof KIT_SIDES)[number];
function kitSide(): KitSide | null {
  if (!KIT_ON) return null;
  try {
    const q = new URLSearchParams(location.search).get("kit");
    if (KIT_SIDES.includes(q as KitSide)) sessionStorage.setItem("wr.kit", q!);
    if (q === "off") sessionStorage.removeItem("wr.kit");
    const s = sessionStorage.getItem("wr.kit");
    return KIT_SIDES.includes(s as KitSide) ? (s as KitSide) : null;
  } catch { return null; }
}
const SocialReturn = lazy(() => import("./modules/settings/SocialReturn")); // MK4: back from Instagram's or Google's sign-in
const isSignHost = () => /^sign\./i.test(location.hostname);

export const Loading = () => <div className="signin"><span className="label">Loading…</span></div>;

/** The demo site's link pages: a share (Review), an invoice, a subscription, a quote, a proposal, a briefing, a Delivery link, a creative doc, brand kit or board, a packet. */
export const DEMO_LINK = /^\/(?:s\/[^/]+(?:\/v\/[^/]+)?|(?:i|sub|q|p|b|dl|cd|kit|cv|pk)\/[A-Za-z0-9_-]{16,64})\/?$/;

export default function App() {
  const { isLoading, isAuthenticated } = useConvexAuth(), setting = useSettingUp();
  useEffect(() => { if (!isLoading && !isAuthenticated) { setSentryUser(null); clearUnread(); clearFinished(); clearTrail(); } }, [isLoading, isAuthenticated]); // cleared on sign-out
  const { path, search } = useLocation();
  if (/^(www\.)?wranglerportal\.com$/i.test(location.hostname)) return <HoldingPage />;
  if (Kit && path.startsWith("/__kit")) return <Suspense fallback={<Loading />}><Kit /></Suspense>;
  // Nov 22 (Heston): the will walkthrough at a hidden address, in no menu and with no sign-in, so he and Emily-Rose can
  // each make their own on their own computer. It calls nothing on the server (WillPage.WILL_PATH says the same).
  if (/^\/will\/r8vq2n5w\/?$/.test(path)) return <Suspense fallback={<Loading />}><WillPage /></Suspense>;
  const keep = /^[0-9a-f]{64}$/.exec(new URLSearchParams(search).get("keep") ?? ""); // two-step sign-in: the emailed "Stop the reset"
  if (keep) return <StopReset token={keep[0]} />;
  // App build N2 (Dec 17): a page opened inside the iPhone or Mac app signs in with the app's one-time code first.
  if (/^\/app-handoff\/?$/.test(path)) return <AppHandoff />;
  // Dec 16: Delete my account's done page stands on its own, signed in or out (it signs this browser out itself).
  if (/^\/account-deleted\/?$/.test(path)) return <Suspense fallback={<Loading />}><AccountDeleted /></Suspense>;
  // D212/D218 (Dec 4): the demo site. A link's welcome page needs no sign-in; signed out, it asks for the link again
  // (an ended link signs its visitor out); signed in, the demo bar sits over every page.
  if (isDemoSite()) {
    const d = /^\/d\/([A-Za-z0-9]{16,64})\/?$/.exec(path);
    if (d) return <DemoWelcome token={d[1]} />;
    if (isLoading) return <Loading />;
    if (!isAuthenticated) return <DemoSignedOut />;
    if (setting) return <><DemoBar /><SettingUp /></>; // as in Links. The demo itself never asks for a second step; the iPhone app's practice copy runs as one and does
    // Dec 16: a link inside the demo (a cut's Review, an invoice's View and pay, a quote or proposal, a briefing, a Delivery
    // link) opens its own page, as it does on the live site, with the demo bar over it. Before this, every address went
    // straight to the signed-in pages, so those buttons landed on Home. Signing links (/x/) were already handled by SignedIn.
    if (DEMO_LINK.test(path)) return <><DemoBar /><Links /></>;
    return <><DemoBar /><SignedIn /></>;
  }
  return <Links />;
}

/** The link pages that work signed in or out (and, signed in on the demo site, under the demo bar), then the signed-in app. */
function Links() {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const { path, search } = useLocation();
  const kit = kitSide(), setting = useSettingUp();
  if (KitApp && kit) {
    const guestKit = /^\/guest(?:\/([A-Za-z0-9_-]{16,64}))?\/?$/.exec(path);
    if (guestKit && (kit === "guest" || kit === "guestout")) return <Suspense fallback={<Loading />}><KitApp side={kit}><Suspense fallback={<Loading />}><GuestApp key={guestKit[1] ?? "home"} token={guestKit[1] ?? null} /></Suspense></KitApp></Suspense>;
    const sh = /^\/s\/([^/]+)(?:\/v\/([^/]+))?\/?$/.exec(path);
    if (SIGNUP_PATH.test(path)) return <Suspense fallback={<Loading />}><KitApp side={kit}><Suspense fallback={<Loading />}><SignUpPage /></Suspense></KitApp></Suspense>; // MT4: open with ?kit=guestout
    const jk = /^\/team\/join\/([A-Za-z0-9_-]{20,64})\/?$/.exec(path); // Phase 5e: the Join page
    if (jk) return <Suspense fallback={<Loading />}><KitApp side={kit}><Suspense fallback={<Loading />}><JoinTeam token={jk[1]} /></Suspense></KitApp></Suspense>;
    const qk = /^\/q\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path); // D149: the no-account quote page
    if (qk) return <Suspense fallback={<Loading />}><KitApp side={kit}><Suspense fallback={<Loading />}><ClientQuote token={qk[1]} /></Suspense></KitApp></Suspense>;
    const brief = /^\/b\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path); // D147: the no-login briefing page
    const bk = /^\/book\/([a-z0-9-]{1,64})\/?$/.exec(path), ck = /^\/call\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path); // Phase 5d: booking calls
    if (bk) return <Suspense fallback={<Loading />}><KitApp side={kit}><Suspense fallback={<Loading />}><CallBookingPage slug={bk[1]} /></Suspense></KitApp></Suspense>;
    if (ck) return <Suspense fallback={<Loading />}><KitApp side={kit}><Suspense fallback={<Loading />}><CallPage token={ck[1]} /></Suspense></KitApp></Suspense>;
    const mk = /^\/m\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path);
    if (mk) return <Suspense fallback={<Loading />}><KitApp side={kit}><Suspense fallback={<Loading />}><LeadMessages token={mk[1]} /></Suspense></KitApp></Suspense>;
    if (brief) return <Suspense fallback={<Loading />}><KitApp side={kit}><Suspense fallback={<Loading />}><BriefingLink token={brief[1]} /></Suspense></KitApp></Suspense>;
    const dlk = /^\/dl\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path); // 5n: a client's Delivery link
    if (dlk) return <Suspense fallback={<Loading />}><KitApp side={kit}><Suspense fallback={<Loading />}><SharedDelivery token={dlk[1]} /></Suspense></KitApp></Suspense>;
    const pkk = /^\/pk\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path); // D242: a marketing packet's link
    if (pkk) return <Suspense fallback={<Loading />}><KitApp side={kit}><Suspense fallback={<Loading />}><SharedPacket token={pkk[1]} /></Suspense></KitApp></Suspense>;
    const cpub = /^\/(cd|kit|cv)\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path); // 5l: a creative doc, kit or board's link
    if (cpub) return <Suspense fallback={<Loading />}><KitApp side={kit}><Suspense fallback={<Loading />}>{cpub[1] === "cd" ? <SharedCreativeDoc token={cpub[2]} /> : cpub[1] === "kit" ? <SharedKit token={cpub[2]} /> : <SharedCanvas token={cpub[2]} />}</Suspense></KitApp></Suspense>;
    const inv = /^\/i\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path);
    if (inv) {
      const page = (inShell: boolean) => <Suspense fallback={<Loading />}><ClientInvoice token={inv[1]} inShell={inShell} /></Suspense>;
      return <Suspense fallback={<Loading />}><KitApp side={kit}>{new URLSearchParams(search).has("out") ? page(false) : <ShareForMember video={false} page={page} />}</KitApp></Suspense>;
    }
    return <Suspense fallback={<Loading />}><KitApp side={kit}>{sh ? <ShareForMember video={!!sh[2]} page={(inShell) => <SharePage inShell={inShell} token={sh[1]} videoId={(sh[2] as Id<"videos"> | undefined) ?? null} versionNumber={null} noteId={null} />} /> : <SignedIn />}</KitApp></Suspense>;
  }
  const signer = (isSignHost() ? /^\/(?:x\/)?([A-Za-z0-9_-]{16,64})\/?$/ : /^\/x\/([A-Za-z0-9_-]{16,64})\/?$/).exec(path);
  const copied = (isSignHost() ? /^\/(?:x\/)?c\/([A-Za-z0-9_-]{16,64})\/?$/ : /^\/x\/c\/([A-Za-z0-9_-]{16,64})\/?$/).exec(path); // D160
  if (copied) return <Suspense fallback={<Loading />}><CopyPage key={copied[1]} token={copied[1]} /></Suspense>;
  if ((isSignHost() && /^\/verify\/?$/.test(path)) || /^\/x\/verify\/?$/.test(path)) return <Suspense fallback={<Loading />}><VerifyPage /></Suspense>;
  if (signer) return <Suspense fallback={<Loading />}><SignerApp key={signer[1]} token={signer[1]} /></Suspense>;
  if (isSignHost()) return <SignHostHome />;
  if (setting && isAuthenticated) return <SettingUp />; // two-step sign-in, being set up at the door: nothing else until its codes are kept
  // A share link (C3) works signed in or out; the page decides what the link shows.
  const share = /^\/s\/([^/]+)(?:\/v\/([^/]+))?\/?$/.exec(path);
  if (share) {
    if (isLoading) return <Loading />;
    const params = new URLSearchParams(search);
    const page = (inShell: boolean) => <SharePage key={share[1]} inShell={inShell} token={share[1]} videoId={(share[2] as Id<"videos"> | undefined) ?? null} versionNumber={Number(params.get("version")) || null} noteId={params.get("note")} />;
    return isAuthenticated ? <ShareForMember video={!!share[2]} page={page} /> : page(false);
  }
  // Phase 2b: a subscription link (email 13's "Add payment method") works signed in or out too.
  const subLink = /^\/sub\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path);
  if (subLink) {
    if (isLoading) return <Loading />;
    const page = (inShell: boolean) => <Suspense fallback={<Loading />}><ClientSubscription key={subLink[1]} token={subLink[1]} inShell={inShell} /></Suspense>;
    return isAuthenticated ? <ShareForMember video={false} page={page} /> : page(false);
  }
  // Phase 3b: a quote link (email 18's "View and accept"), no account needed; the same page signed in or out.
  const quoteLink = /^\/q\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path);
  if (quoteLink) return <Suspense fallback={<Loading />}><ClientQuote key={quoteLink[1]} token={quoteLink[1]} /></Suspense>;
  // Phase 3b: a proposal link (email 19's "View proposal"), no account needed; the same page signed in or out.
  const proposalLink = /^\/p\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path);
  if (proposalLink) return <Suspense fallback={<Loading />}><ClientProposal key={proposalLink[1]} token={proposalLink[1]} /></Suspense>;
  // Phase 5d step 1: the booking page (/book/<business>) and a lead's own call (/call/<token>, email 43). No account.
  const bookLink = /^\/book\/([a-z0-9-]{1,64})\/?$/.exec(path);
  if (bookLink) return <Suspense fallback={<Loading />}><CallBookingPage key={bookLink[1]} slug={bookLink[1]} /></Suspense>;
  const callLink = /^\/call\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path);
  if (callLink) return <Suspense fallback={<Loading />}><CallPage key={callLink[1]} token={callLink[1]} /></Suspense>;
  // Phase 5d step 2: a lead's conversation (/m/<token>, email 44). No account.
  const leadMsg = /^\/m\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path);
  if (leadMsg) return <Suspense fallback={<Loading />}><LeadMessages key={leadMsg[1]} token={leadMsg[1]} /></Suspense>;
  // D147: a briefing link (email 58's "Read the briefing", or a copied link), no account needed; the same page signed in or out.
  const briefingLink = /^\/b\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path);
  if (briefingLink) return <Suspense fallback={<Loading />}><BriefingLink key={briefingLink[1]} token={briefingLink[1]} /></Suspense>;
  // 5l (D191, D183): a creative doc's, brand kit's or board's view-only link (/cd, /kit, /cv), no account needed.
  const deliveryLink = /^\/dl\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path); // 5n: a client's Delivery link, no account
  if (deliveryLink) return <Suspense fallback={<Loading />}><SharedDelivery key={deliveryLink[1]} token={deliveryLink[1]} /></Suspense>;
  const packetLink = /^\/pk\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path); // D242: a marketing packet's view-only link, no account
  if (packetLink) return <Suspense fallback={<Loading />}><SharedPacket key={packetLink[1]} token={packetLink[1]} /></Suspense>;
  const creativeLink = /^\/(cd|kit|cv)\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path);
  if (creativeLink) {
    const [, k, tok] = creativeLink;
    return <Suspense fallback={<Loading />}>{k === "cd" ? <SharedCreativeDoc key={tok} token={tok} /> : k === "kit" ? <SharedKit key={tok} token={tok} /> : <SharedCanvas key={tok} token={tok} />}</Suspense>;
  }
  // An invoice link (Part B step 3, the "View and pay" button in email 08) works signed in or out too.
  const invoice = /^\/i\/([A-Za-z0-9_-]{16,64})\/?$/.exec(path);
  if (invoice) {
    if (isLoading) return <Loading />;
    const page = (inShell: boolean) => <Suspense fallback={<Loading />}><ClientInvoice key={invoice[1]} token={invoice[1]} inShell={inShell} /></Suspense>;
    return isAuthenticated ? <ShareForMember video={false} page={page} /> : page(false);
  }
  // Phase 5e: a team invite's link (email 46), no account yet.
  const joinLink = /^\/team\/join\/([A-Za-z0-9_-]{20,64})\/?$/.exec(path);
  if (joinLink) return <Suspense fallback={<Loading />}><JoinTeam key={joinLink[1]} token={joinLink[1]} /></Suspense>;
  // Phase 5b step 4: a call-sheet guest's link (email 41), signed in or out; the page decides.
  const guestLink = /^\/guest(?:\/([A-Za-z0-9_-]{16,64}))?\/?$/.exec(path);
  if (guestLink) return <Suspense fallback={<Loading />}><GuestApp key={guestLink[1] ?? "home"} token={guestLink[1] ?? null} /></Suspense>;
  // MT4: Request an invite and Create your account, open to anyone.
  if (SIGNUP_PATH.test(path)) return <Suspense fallback={<Loading />}><SignUpPage /></Suspense>;
  // MK4: the page Meta gives someone who asked it to have their Instagram data deleted. Signed in or out; it asks nothing.
  if (/^\/connect\/deleted\/?$/.test(path)) return <SystemPage eyebrow="Wrangler Portal" title="Your Instagram connection was deleted." body="WP deleted the Instagram sign-in, the account's name and its number. Posts already on Instagram stay there until you delete them on Instagram." />;
  if (isLoading) return <Loading />;
  if (!isAuthenticated) return <SignIn invitedEmail={new URLSearchParams(location.search).get("invited")} owner={new URLSearchParams(location.search).get("side") === "owner"} vendor={new URLSearchParams(location.search).get("side") === "vendor"} have={new URLSearchParams(location.search).get("have") === "1"} resetEmail={new URLSearchParams(location.search).get("reset")} />;
  return <SignedIn />;
}

function LockedOut({ onSignOut, ended }: { onSignOut: () => void; ended?: boolean }) {
  useEffect(() => { onSignOut(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <SystemPage icon="lock" eyebrow="Wrangler Portal" title={ended ? "You were signed out." : "This phone was signed out."} body={ended ? "This device was signed out. Sign in again with your password." : "Sign in again with your password."}>
      <Button style={{ alignSelf: "flex-start" }} onClick={() => location.assign("/")}>Sign in</Button>
    </SystemPage>
  );
}

function SignedIn() {
  const gate = usePlaceGate(useQuery(api.users.me)); // MT3: the business this tab is showing
  return <>{gate.cover}<UnderCover moved={gate.moved}><SignedInPages me={gate.me} wait={gate.wait} /></UnderCover><StepUpHost /></>;
}

function SignedInPages({ me, wait }: { me: ReturnType<typeof useQuery<typeof api.users.me>>; wait: boolean }) {
  useEffect(() => { setSentryUser(me ? String(me.id) : null); }, [me?.id]); // H3: the error reports carry the account id only
  useDeviceCheckIn(!!me && me.role !== "guest" && me.role !== null); // Phase 5e step 2: Settings › Security's devices, email 47
  useEffect(() => { if (me) registerWorker(); }, [!!me]); // Phase 5e step 4: phone alerts open the portal when tapped
  useAlertsHere(!!me && (me.allowed || me.role === "team")); // Dec 22: this browser's alerts belong to the sign-in open in it
  useDesktopBridge(me && me.role !== "guest" && !me.locked ? me : null); // App build N2: the Mac and Windows app's unread number, alerts and navigation
  const setup = useDeviceSetup(me && !wait && !me.locked && me.role && me.role !== "guest" && me.role !== "admin" ? me : null); // first-time setup in the Mac app
  const { signOut } = useAuthActions();
  const { path, search } = useLocation();
  const signer = (isSignHost() ? /^\/(?:x\/)?([A-Za-z0-9_-]{16,64})\/?$/ : /^\/x\/([A-Za-z0-9_-]{16,64})\/?$/).exec(path);
  const copied = (isSignHost() ? /^\/(?:x\/)?c\/([A-Za-z0-9_-]{16,64})\/?$/ : /^\/x\/c\/([A-Za-z0-9_-]{16,64})\/?$/).exec(path); // D160
  if (copied) return <Suspense fallback={<Loading />}><CopyPage key={copied[1]} token={copied[1]} /></Suspense>;
  if ((isSignHost() && /^\/verify\/?$/.test(path)) || /^\/x\/verify\/?$/.test(path)) return <Suspense fallback={<Loading />}><VerifyPage /></Suspense>;
  if (signer) return <Suspense fallback={<Loading />}><SignerApp key={signer[1]} token={signer[1]} /></Suspense>;
  if (isSignHost()) return <SignHostHome />;
  if (me === undefined) return <Loading />;
  // Q2 (Nov 17): a phone handed over for a release shows only that release and its hand-back, whatever page is opened
  // (the same element as the release page's own route, so the signing in progress keeps its place).
  // Review H1: after five wrong PINs the session was ended on the server; this browser signs out too.
  if (me?.locked?.signedOut) return <LockedOut onSignOut={() => void signOut()} />;
  if (me && "ended" in me && me.ended) return <LockedOut ended onSignOut={() => void signOut()} />; // second review L1
  // Two-step sign-in (Dec 22): only the password so far. The server answers nothing else until it's passed.
  const step = me && "step" in me ? me.step : null;
  if (step) return <StepPage key={`${String(me!.id)}:${step}`} ask={step === "ask"} />;
  if (wait && !me?.locked) return <Loading />; // MT3: which business first, then its pages
  if (me?.locked) return <Suspense fallback={<Loading />}><ReleaseSigning key={me.locked.releaseId} releaseId={me.locked.releaseId} /></Suspense>;
  // Phase 5b step 4 (D127): a call-sheet guest sees their call sheets and nothing else, whatever address they open.
  if (me && me.role === "guest") return <Suspense fallback={<Loading />}><GuestApp token={null} /></Suspense>;
  // MT1 (Heston, Dec 21; MT1-D1): the platform admin's own login sees the admin pages only (businesses, demos, Site watch,
  // deleted businesses), whatever address is opened. It belongs to no business, so nothing of one is there to show.
  if (me && me.role === "admin") return <Suspense fallback={<Loading />}><PlatformAdmin me={me} /></Suspense>;
  // MT4: the business this device is in is paused by WranglerPortal, whatever address is opened.
  if (me?.paused) return <PausedHome paused={me.paused} onSignOut={() => void signOut()} />;
  // First-time setup (Heston, Dec 22): the Mac app's own steps, once per person on each computer, before their pages.
  if (setup && me && !keepsPage(path, search)) return <DeviceSetup key={`${me.id}:${setup.again}`} me={me} run={setup} />;
  // Phase 3c step 4: vendors get the vendor side (their bookings, briefings and invoices), nothing else.
  if (me && !me.allowed && me.role === "vendor") {
    // A client page's address (from a client email) on the vendor side: offer the switch.
    if ((me.sides ?? []).includes("client") && /^\/(projects|requests|shoots|call-sheets|briefs|words|inbox|docs|payments|sub)(\/|$)/.test(path)) return <ClientSidePrompt />;
    return <Suspense fallback={<Loading />}><VendorApp me={me} /></Suspense>;
  }
  // Clients (C1): their own page, nothing of the owner's side.
  if (me && !me.allowed && me.role === "client") {
    return <ClientShell me={me} />;
  }
  // Phase 5e: a team member works in the back office, with what their role allows.
  const team = !!me && me.role === "team" && !!me.team;
  if (!me || (!me.allowed && !team)) {
    return (
      <SystemPage eyebrow="WranglerPortal" title="No business here yet." body={<>{me?.email ? <>You're signed in as {me.email}, but this login isn't in any business now.</> : <>This login isn't in any business now.</>} When a business invites you, its email opens it here.</>}>
        <InviteCards inCard />
        <Button style={{ alignSelf: "flex-start" }} onClick={() => void signOut()}>Sign out</Button>
      </SystemPage>
    );
  }
  const params = new URLSearchParams(search);
  const video = /^\/v\/([^/]+)\/?$/.exec(path);
  const project = /^\/projects\/([^/]+)\/?$/.exec(path.replace(/^\/projects\/not-attached\/?$/, "/x"));
  const signDoc = /^\/sign\/d\/([^/]+)\/?$/.exec(path);
  const clientRec = /^\/clients\/([^/]+)\/?$/.exec(path);
  const sentNote = /^\/sent\/([^/]+)\/?$/.exec(path);
  let page: React.ReactNode;
  const overview = /^\/(clients|review|sign|proposals|vendors)\/overview\/?$/.exec(path); // Phase 5b step 2: a tool's overview, before the pages that would read "overview" as an id
  const OVERVIEW = { clients: ClientsOverview, review: ReviewOverview, sign: DocsOverview, proposals: ProposalsOverview, vendors: VendorsOverview } as const;
  const back = /^\/connect\/(instagram|youtube)\/?$/.exec(path);
  if (back) page = <Suspense fallback={<Loading />}><SocialReturn platform={back[1] as "instagram" | "youtube"} /></Suspense>;
  else if (overview) { const Page = OVERVIEW[overview[1] as keyof typeof OVERVIEW]; page = <Suspense fallback={<Loading />}><Page /></Suspense>; }
  else if (video) page = <VideoPage key={video[1]} videoId={video[1] as Id<"videos">} versionNumber={Number(params.get("version")) || null} noteId={params.get("note")} />;
  else if (project) { const t = params.get("tab"); page = <Suspense fallback={<Loading />}><ProjectPage key={project[1]} projectId={project[1] as Id<"projects">} tab={(["tasks", "cuts", "documents", "invoices", "shoots", "forms", "notes", "meetings", "pictures", "delivery", "ledger"].includes(t ?? "") ? t : "overview") as ProjectTab} /></Suspense>; }
  else if (/^\/projects\/not-attached\/?$/.test(path)) page = <Suspense fallback={<Loading />}><NotAttached /></Suspense>; // Nov 16: How everything connects
  else if (path.startsWith("/projects")) page = <Suspense fallback={<Loading />}><ProjectsHub /></Suspense>;
  else if (/^\/review\/library\/?$/.test(path)) page = <Projects key="all" />; // the cuts library (was /projects)
  else if (/^\/payments\/invoices\/new\/?$/.test(path)) page = <Suspense fallback={<Loading />}><InvoiceEditor key={search} clientId={params.get("client")} projectId={params.get("project")} /></Suspense>;
  else if (/^\/payments\/invoices\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><InvoiceDetail key={id} invoiceId={id} /></Suspense>; }
  else if (/^\/payments\/invoices\/?$/.test(path)) page = <Suspense fallback={<Loading />}><InvoicesPage key={search} /></Suspense>;
  else if (/^\/payments\/?$/.test(path)) page = <Suspense fallback={<Loading />}><PaymentsOverview /></Suspense>;
  else if (/^\/payments\/reports\/?$/.test(path)) page = <Suspense fallback={<Loading />}><ReportsPage /></Suspense>;
  else if (/^\/payments\/subscriptions\/?$/.test(path)) page = <Suspense fallback={<Loading />}><SubscriptionsPage /></Suspense>;
  else if (/^\/payments\/subscriptions\/new\/?$/.test(path)) page = <Suspense fallback={<Loading />}><StartSubscription key={search} clientId={params.get("client")} /></Suspense>;
  else if (/^\/payments\/subscriptions\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><SubscriptionDetail key={id} subscriptionId={id} /></Suspense>; }
  else if (/^\/payments\/quotes\/?$/.test(path)) page = <Suspense fallback={<Loading />}><QuotesPage /></Suspense>;
  else if (/^\/payments\/quotes\/new\/?$/.test(path)) page = <Suspense fallback={<Loading />}><QuoteEditor key={search} clientId={params.get("client")} dealId={params.get("deal")} /></Suspense>;
  else if (/^\/payments\/quotes\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><QuoteDetail key={id} quoteId={id} /></Suspense>; }
  else if (/^\/payments\/plans\/?$/.test(path)) page = <Suspense fallback={<Loading />}><PlansPage /></Suspense>;
  else if (/^\/payments\/products\/?$/.test(path)) page = <Suspense fallback={<Loading />}><ProductsPage /></Suspense>;
  else if (/^\/payments\/products\/new\/?$/.test(path)) page = <Suspense fallback={<Loading />}><ProductEditor key="new" /></Suspense>;
  else if (/^\/payments\/products\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><ProductEditor key={id} productId={id} /></Suspense>; }
  else if (/^\/payments\/plans\/new\/?$/.test(path)) page = <Suspense fallback={<Loading />}><PlanEditor key="new" /></Suspense>;
  else if (/^\/payments\/plans\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><PlanEditor key={id} planId={id} /></Suspense>; }
  else if (signDoc) page = <Suspense fallback={<Loading />}><SignDoc key={signDoc[1]} documentId={signDoc[1] as Id<"wsDocuments">} versionNumber={Number(params.get("v")) || null} /></Suspense>;
  else if (path.startsWith("/sign/signature")) page = <Suspense fallback={<Loading />}><SignSignature /></Suspense>;
  else if (path.startsWith("/sign/connector")) page = <Settings me={me} />; // now Settings › Claude connectors
  else if (/^\/sign\/docs\/?$/.test(path)) page = <Suspense fallback={<Loading />}><SignDocs /></Suspense>;
  else if (/^\/sign\/new\/?$/.test(path)) page = <Suspense fallback={<Loading />}><SignNew /></Suspense>;
  else if (/^\/sign\/b\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3] as Id<"wsBuilds">; page = <Suspense fallback={<Loading />}><Builder key={id} mode={{ kind: "build", buildId: id }} /></Suspense>; }
  else if (/^\/sign\/templates\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3] as Id<"wsTemplates">; page = <Suspense fallback={<Loading />}><Builder key={id} mode={{ kind: "template", templateId: id }} /></Suspense>; }
  else if (/^\/sign\/templates\/?$/.test(path)) page = <Suspense fallback={<Loading />}><SignTemplates /></Suspense>;
  else if (path.startsWith("/sign")) page = <Suspense fallback={<Loading />}><SignHome /></Suspense>;
  else if (/^\/pre-pro\/?$/.test(path)) page = <Suspense fallback={<Loading />}><PreProLanding /></Suspense>;
  else if (/^\/pre-pro\/docs\/?$/.test(path)) page = <Suspense fallback={<Loading />}><CreativeDocs key={search} /></Suspense>; // the same doc maker as Creative planning
  else if (/^\/sales\/?$/.test(path)) page = <Suspense fallback={<Loading />}><SalesLanding /></Suspense>;
  else if (/^\/finances\/?$/.test(path)) page = <Suspense fallback={<Loading />}><FinancesLanding /></Suspense>;
  else if (/^\/budget(?:\/(?:transactions|budgets|recurring|taxes|setup))?\/?$/.test(path)) page = <Suspense fallback={<Loading />}><BudgetPages /></Suspense>;
  else if (/^\/marketing\/?$/.test(path)) page = <Suspense fallback={<Loading />}><MarketingLanding /></Suspense>;
  else if (/^\/marketing\/[^/]+(\/[^/]+)?\/?$/.test(path) && marketingLive(path.split("/")[2])) { // a finished Marketing page, or one thing on it (modules/marketing/live.ts)
    const [, , k, id] = path.split("/"); const Page = MARKETING_LIVE[k as keyof typeof MARKETING_LIVE]!;
    page = <Suspense fallback={<Loading />}><Page key={k} id={id || null} params={params} /></Suspense>;
  }
  else if (/^\/marketing\/[^/]+\/?$/.test(path)) page = <Suspense fallback={<Loading />}><MarketingSoon page={path.split("/")[2]} /></Suspense>;
  else if (/^\/production\/?$/.test(path)) page = <Suspense fallback={<Loading />}><ProductionOverview /></Suspense>;
  else if (/^\/production\/shoots\/[^/]+\/shot-list\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><ShotChecklistPage key={id} shootId={id} /></Suspense>; } // Nov 16
  else if (/^\/production\/shoots\/?$/.test(path)) page = <Suspense fallback={<Loading />}><ProductionShoots key={search} /></Suspense>;
  else if (/^\/messages\/?$/.test(path)) page = <Suspense fallback={<Loading />}><OwnerMessages /></Suspense>;
  else if (/^\/production\/(pre-pro|prin-pro|post-pro)\/?$/.test(path)) { const k = path.split("/")[2] as "pre-pro" | "prin-pro" | "post-pro"; page = <Suspense fallback={<Loading />}><ProductionStage key={k} stage={k} /></Suspense>; }
  else if (/^\/production\/delivery\/?$/.test(path)) page = <Moved to="/delivery" />; // the old "Coming soon" page (D150): old links and bookmarks open Delivery (5n)
  else if (/^\/production\/tools\/?$/.test(path)) page = <Suspense fallback={<Loading />}><ProductionTools /></Suspense>;
  else if (/^\/production\/sun\/?$/.test(path)) page = <Suspense fallback={<Loading />}><SunPage /></Suspense>;
  else if (/^\/production\/looks(\/[^/]+)?\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}>{id ? <RecipeEditor key={id} id={id} lut={params.get("lut")} /> : <Looks />}</Suspense>; }
  else if (/^\/production\/pictures(\/[^/]+)?\/?$/.test(path)) { const id = path.split("/")[3] || undefined; const on = (["client", "project"] as const).flatMap((kind) => { const of = params.get(kind); return !id && of ? [{ kind, id: of }] : []; })[0]; page = <Suspense fallback={<Loading />}><Pictures key={id ?? on?.id ?? ""} folderId={id} on={on} /></Suspense>; }
  else if (/^\/production\/shoots\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; const t = params.get("tab"); page = <Suspense fallback={<Loading />}><ShootPage key={id} shootId={id} tab={(["callsheet", "shotlist", "gear", "releases", "locations", "pictures"].includes(t ?? "") ? t : "overview") as ShootTab} /></Suspense>; } // 5i (D203)
  else if (/^\/production\/gear\/packing\/?$/.test(path)) page = <Suspense fallback={<Loading />}><PackingListsPage /></Suspense>; // 5j
  else if (/^\/production\/gear\/packing\/[^/]+\/?$/.test(path)) { const id = path.split("/")[4]; page = <Suspense fallback={<Loading />}><PackingListEditor key={id} listId={id} /></Suspense>; }
  else if (/^\/delivery(\/[^/]+)?\/?$/.test(path)) page = <Suspense fallback={<Loading />}><OwnerDelivery projectId={path.split("/")[2] || null} /></Suspense>; // 5n; one component, so its folder menu stays put from page to page
  else if (/^\/work\/?$/.test(path)) page = <Suspense fallback={<Loading />}><MyTasks key={search} /></Suspense>; // 5m (D248: /work?task=… opens that task)
  else if (/^\/work\/all\/?$/.test(path)) page = <Suspense fallback={<Loading />}><AllTasks key={search} /></Suspense>;
  else if (/^\/work\/lists\/?$/.test(path)) page = <Suspense fallback={<Loading />}><TodoLists key={search} /></Suspense>;
  else if (/^\/work\/notes\/?$/.test(path)) page = <Suspense fallback={<Loading />}><NotesPage noteId={params.get("note")} /></Suspense>;
  else if (/^\/work\/meetings\/?$/.test(path)) page = <Suspense fallback={<Loading />}><MeetingsPage meetingId={params.get("meeting")} /></Suspense>;
  else if (/^\/work\/templates\/?$/.test(path)) page = <Suspense fallback={<Loading />}><WorkTemplates /></Suspense>;
  else if (/^\/creative\/?$/.test(path)) page = <Suspense fallback={<Loading />}><CreativeOverview /></Suspense>; // 5l
  else if (/^\/creative\/docs\/?$/.test(path)) page = <Suspense fallback={<Loading />}><CreativeDocs key={search} /></Suspense>;
  else if (/^\/creative\/docs\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><CreativeDocPage key={id} docId={id} /></Suspense>; }
  else if (/^\/creative\/kits\/?$/.test(path)) page = <Suspense fallback={<Loading />}><BrandKits key={search} /></Suspense>;
  else if (/^\/creative\/kits\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><KitPage key={id} kitId={id} /></Suspense>; }
  else if (/^\/creative\/canvas\/?$/.test(path)) page = <Suspense fallback={<Loading />}><CanvasList key={search} /></Suspense>;
  else if (/^\/creative\/canvas\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><CanvasPage key={id} canvasId={id} /></Suspense>; }
  else if (/^\/creative\/locations\/?$/.test(path)) page = <Suspense fallback={<Loading />}><LocationsPage /></Suspense>; // 5k
  else if (/^\/creative\/locations\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><PlacePage key={id} placeId={id} /></Suspense>; }
  else if (/^\/production\/gear\/?$/.test(path)) page = <Suspense fallback={<Loading />}><GearPage /></Suspense>;
  else if (/^\/production\/gear\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><GearItem key={id} gearId={id} /></Suspense>; }
  else if (/^\/production\/calendar\/?$/.test(path)) page = <Suspense fallback={<Loading />}><CalendarPage /></Suspense>;
  else if (/^\/production\/shot-lists\/?$/.test(path)) page = <Suspense fallback={<Loading />}><ShotListsPage /></Suspense>; // Nov 16
  else if (/^\/production\/shot-lists\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><ShotListEditor key={id} listId={id} /></Suspense>; }
  else if (/^\/production\/call-sheets\/?$/.test(path)) page = <Suspense fallback={<Loading />}><CallSheetsPage key={search} /></Suspense>;
  else if (/^\/production\/call-sheets\/new\/?$/.test(path)) page = <Suspense fallback={<Loading />}><NewCallSheet key={search} shootId={params.get("shoot")} templateId={params.get("template")} /></Suspense>;
  else if (/^\/production\/call-sheets\/templates\/[^/]+\/?$/.test(path)) { const id = path.split("/")[4]; page = <Suspense fallback={<Loading />}><CallSheetTemplate key={id} templateId={id} /></Suspense>; }
  else if (/^\/production\/call-sheets\/[^/]+\/questions\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><CallSheetQuestions key={id} callSheetId={id} /></Suspense>; }
  else if (/^\/production\/call-sheets\/[^/]+\/edit\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><CallSheetEditor key={id} callSheetId={id} /></Suspense>; }
  else if (/^\/production\/call-sheets\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><CallSheetDetail key={id} callSheetId={id} /></Suspense>; }
  else if (/^\/vendors\/?$/.test(path)) page = <Suspense fallback={<Loading />}><VendorsPage /></Suspense>;
  else if (/^\/vendors\/briefings\/?$/.test(path)) page = <Suspense fallback={<Loading />}><BriefingsPage /></Suspense>;
  else if (/^\/vendors\/briefings\/templates\/[^/]+\/?$/.test(path)) { const id = path.split("/")[4]; page = <Suspense fallback={<Loading />}><BriefingTemplateBuilder key={id} templateId={id} /></Suspense>; }
  else if (/^\/vendors\/briefings\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><BriefingBuilder key={id} briefingId={id} /></Suspense>; }
  else if (/^\/vendors\/payments\/?$/.test(path)) page = <Suspense fallback={<Loading />}><VendorPaymentsPage /></Suspense>;
  else if (/^\/vendors\/payments\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><VendorInvoicePage key={id} invoiceId={id} /></Suspense>; }
  else if (/^\/vendors\/bookings\/?$/.test(path)) page = <Suspense fallback={<Loading />}><BookingsPage /></Suspense>;
  else if (/^\/vendors\/bookings\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><BookingPage key={id} bookingId={id} /></Suspense>; }
  else if (/^\/vendors\/[^/]+\/?$/.test(path)) { const id = path.split("/")[2]; page = <Suspense fallback={<Loading />}><VendorPage key={id} vendorId={id} /></Suspense>; }
  else if (/^\/proposals\/?$/.test(path)) page = <Suspense fallback={<Loading />}><ProposalsPage /></Suspense>;
  else if (/^\/proposals\/new\/?$/.test(path)) page = <Suspense fallback={<Loading />}><NewProposal key={search} clientId={params.get("client")} dealId={params.get("deal")} /></Suspense>;
  else if (/^\/proposals\/questionnaire\/?$/.test(path)) page = <Suspense fallback={<Loading />}><QuestionnaireEditor /></Suspense>;
  else if (/^\/proposals\/questionnaire\/preview\/?$/.test(path)) page = <Suspense fallback={<Loading />}><QuestionnaireRunner key="preview" preview /></Suspense>;
  else if (/^\/proposals\/[^/]+\/questions\/?$/.test(path)) { const id = path.split("/")[2]; page = <Suspense fallback={<Loading />}><QuestionnaireRunner key={id} proposalId={id} /></Suspense>; }
  else if (/^\/proposals\/templates\/?$/.test(path)) page = <Suspense fallback={<Loading />}><ProposalTemplates /></Suspense>;
  else if (/^\/proposals\/templates\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3] as Id<"wsTemplates">; page = <Suspense fallback={<Loading />}><Builder key={id} mode={{ kind: "template", templateId: id, proposal: true }} /></Suspense>; }
  else if (/^\/proposals\/[^/]+\/?$/.test(path)) { const id = path.split("/")[2]; page = <Suspense fallback={<Loading />}><ProposalBuilder key={id} proposalId={id} /></Suspense>; }
  else if (/^\/clients\/pipeline\/?$/.test(path)) page = <Suspense fallback={<Loading />}><Pipeline /></Suspense>;
  else if (/^\/clients\/follow-ups\/?$/.test(path)) page = <Suspense fallback={<Loading />}><FollowUps /></Suspense>;
  else if (/^\/clients\/testimonials\/?$/.test(path)) page = <Suspense fallback={<Loading />}><TestimonialsPage /></Suspense>;
  else if (/^\/clients\/deals\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><DealPage key={id} dealId={id} /></Suspense>; }
  else if (/^\/clients\/people\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><ContactPage key={id} personId={id} /></Suspense>; }
  else if (/^\/clients\/estimates\/new\/?$/.test(path)) page = <Suspense fallback={<Loading />}><EstimatePage key={search} dealId={params.get("deal")} clientId={params.get("client")} projectId={params.get("project")} briefId={params.get("brief")} /></Suspense>;
  else if (/^\/clients\/estimates\/[^/]+\/?$/.test(path)) { const id = path.split("/")[3]; page = <Suspense fallback={<Loading />}><EstimatePage key={id} estimateId={id} /></Suspense>; }
  else if (/^\/clients\/?$/.test(path)) page = <ClientsPage />;
  else if (/^\/sent\/?$/.test(path)) page = <SentPage />;
  else if (sentNote && sentNote[1] !== "new") page = <SentNote key={sentNote[1]} noteId={sentNote[1] as Id<"inboxNotes">} sent={Number(params.get("sent")) || null} />;
  else if (/^\/sent\/new\/?$/.test(path)) page = <PostNote key={params.get("note") ?? "new"} noteId={(params.get("note") as Id<"inboxNotes"> | null) ?? null} clientId={(params.get("client") as Id<"clients"> | null) ?? null} />;
  else if (clientRec) { const t = params.get("tab"); page = <ClientPage key={clientRec[1]} clientId={clientRec[1] as Id<"clients">} tab={(["projects", "shared", "documents", "inbox", "brand", "notes", "meetings", "pictures", "settings"].includes(t ?? "") ? t : "overview") as ClientTab} />; }
  else if (path.startsWith("/activity")) page = <ActivityPage />;
  else if (path.startsWith("/register")) page = <Settings me={me} />; // now Settings › Register
  else if (/^\/settings\/help\/edit\/[^/]+\/?$/.test(path)) { const id = path.split("/")[4]; page = <Suspense fallback={<Loading />}><Builder key={id} mode={{ kind: "template", templateId: id as Id<"wsTemplates">, guide: params.get("guide") ?? "" }} /></Suspense>; }
  else if (/^\/settings\/brief\/questions\/?$/.test(path)) page = <Suspense fallback={<Loading />}><QuestionnaireEditor kind="kickoff" /></Suspense>;
  else if (/^\/settings\/brief\/preview\/?$/.test(path)) page = <ClientBriefPage key="preview" preview />;
  else if (/^\/settings\/delete-account\/?$/.test(path)) page = <Suspense fallback={<Loading />}><DeleteAccountPage /></Suspense>; // Dec 16: Delete my account
  else if (path.startsWith("/settings")) page = <Settings me={me} />;
  else if (/^\/confirm\/[^/]+\/?$/.test(path)) { const id = path.split("/")[2]; page = <ConfirmPage key={id} id={id} />; } // Phase 8a: a connector request
  else if (/^\/notifications\/?$/.test(path)) page = <NotificationsPage />; // Phase 5e step 4: the bell's See all
  else if (/^\/more\/?$/.test(path)) page = <MorePage me={me} side="owner" />;
  else if (/^\/review\/?$/.test(path)) page = <Home />; // Review's main page
  else page = <OwnerHome />; // "/": the back-office Home
  // Phase 5e: a team member's Dashboard and Account are their own; a page their role can't use is the no-access page,
  // and a page that still asks for something the role can't have falls back to it too.
  if (team) {
    const perms = me.team!.perms as Perms;
    if (path === "/" || path === "") page = <Suspense fallback={<Loading />}><TeamHome name={me.name} /></Suspense>;
    else if (/^\/settings\/delete-account\/?$/.test(path)) page = <Suspense fallback={<Loading />}><DeleteAccountPage /></Suspense>; // Dec 16: their own login, whatever their switches
    else if ((/^\/settings\/?$/.test(path) && !perms.settings) || /^\/settings\/account\/?$/.test(path)) page = <Suspense fallback={<Loading />}><TeamAccount me={me} /></Suspense>;
    else if (!canOpen(path, perms, true, me.team!.role)) page = <Suspense fallback={<Loading />}><NoAccess /></Suspense>;
    page = <NotAllowedBoundary key={path} fallback={<Suspense fallback={<Loading />}><NoAccess /></Suspense>}>{page}</NotAllowedBoundary>;
  }
  // 5i (D193): signing a release in person is full screen: the signer sees nothing of the portal (no menu, no tabs).
  const releaseSign = /^\/releases\/([^/]+)\/sign\/?$/.exec(path);
  // Phase 7 (D110): the platform admin page stands on its own (frame 751:1808); it answers only for Heston.
  // Phase 7 step 2 (D109): a new business's setup (steps 2–6) stands on its own like Welcome.
  // Dec 23: a team member has its last page only (WP's own apps).
  if (/^\/setup\/?$/.test(path)) return <Suspense fallback={<Loading />}><Setup team={team} start={Number(params.get("step")) || null} /></Suspense>;
  if (/^\/admin\/?$/.test(path) && !team) return <Suspense fallback={<Loading />}><PlatformAdmin me={me} /></Suspense>;
  if (releaseSign && !team) return <Suspense fallback={<Loading />}><ReleaseSigning key={releaseSign[1]} releaseId={releaseSign[1]} /></Suspense>;
  // Work surfaces get no background light, so nothing competes with the video or the document.
  const workSurface = Boolean(video) || /^\/sign\/(b|d)\//.test(path) || /^\/sign\/templates\/[^/]+/.test(path) || /^\/production\/call-sheets\/([^/]+\/edit|templates\/[^/]+)/.test(path) || /^\/settings\/help\/edit\//.test(path);
  return (
    <UploadProvider>
      <Shell me={me} overlay={Boolean(video)} light={!workSurface}>{!video && <TwoStepNotice />}<AskAgain waiting={<Loading />}>{page}</AskAgain></Shell>
    </UploadProvider>
  );
}

type MeRow = NonNullable<ReturnType<typeof useQuery<typeof api.users.me>>>;
function ClientShell({ me, overlay = false, children }: { me: MeRow; overlay?: boolean; children?: React.ReactNode }) {
  const { path, search } = useLocation();
  // Phase 7 step 5: onboarding stands on its own, like setup (no menu or tabs).
  if (!children && /^\/welcome\/?$/.test(path)) return <Suspense fallback={<Loading />}><ClientWelcome start={Number(new URLSearchParams(search).get("step")) || null} /></Suspense>;
  return <ClientShellIn me={me} overlay={overlay}>{children}</ClientShellIn>;
}
function ClientShellIn({ me, overlay, children }: { me: MeRow; overlay: boolean; children?: React.ReactNode }) {
  const mine = useQuery(api.shares.mine, {});
  const client = (mine ?? []).find((s) => s.client)?.client ?? null;
  return <Shell me={me} side="client" overlay={overlay} subtitle={client}>{!overlay && <ResetNotice />}{children ?? <ClientRoutes me={me} />}</Shell>;
}

// A share link opened by a signed-in client: inside their portal (P1 / Client / Review › project); the video page
// fills the screen with the menu button (overlay). Owners and guests see the share page on its own, as before.
function ShareForMember({ video, page }: { video: boolean; page: (inShell: boolean) => React.ReactNode }) {
  const me = useQuery(api.users.me);
  // Signed in on a share link: this browser says which device it is too (security review, Dec 17: else the owner is told
  // of a sign-in that "didn't say which device").
  useDeviceCheckIn(!!me && me.role !== "guest" && me.role !== null);
  useDesktopBridge(me && me.role !== "guest" && !me.locked ? me : null); // the Mac app's alerts and unread number go on while a client watches a cut or reads an invoice
  if (me === undefined) return <Loading />;
  if (me && !me.allowed && me.role === "client") return <ClientShell me={me} overlay={video}>{page(true)}</ClientShell>;
  return <>{page(false)}</>;
}

// The client side (P1 / Client): Home, Inbox, Review, Docs, Settings, and More on phones.
function ClientRoutes({ me }: { me: { name: string | null; email: string } }) {
  const { path, search } = useLocation();
  const params = new URLSearchParams(search);
  if (/^\/more\/?$/.test(path)) return <MorePage me={me as never} side="client" />;
  if (/^\/messages\/?$/.test(path)) return <Suspense fallback={<Loading />}><ClientMessages /></Suspense>; // Phase 5d step 2
  if (/^\/inbox\/?$/.test(path)) return <ClientInbox itemId={params.get("item")} />;
  if (/^\/(docs|documents)\/?$/.test(path)) { const t = params.get("tab"); return <ClientDocuments tab={(t === "signed" || t === "cancelled" ? t : "to_sign") as DocTab} />; }
  if (/^\/review\/?$/.test(path)) return <ClientReview me={me} />;
  if (/^\/delivery\/?$/.test(path)) return <Suspense fallback={<Loading />}><ClientDelivery /></Suspense>; // 5n
  if (/^\/payments(\/invoices)?\/?$/.test(path)) return <Suspense fallback={<Loading />}><ClientInvoices /></Suspense>;
  if (/^\/payments\/subscriptions\/?$/.test(path)) return <Suspense fallback={<Loading />}><ClientSubscriptions /></Suspense>;
  const shoot = /^\/shoots\/([^/]+)\/?$/.exec(path);
  if (shoot) return <ClientShootPage key={shoot[1]} shootId={shoot[1]} />;
  const sheet = /^\/call-sheets\/([^/]+)\/?$/.exec(path); // Phase 5b step 3: a call sheet sent to them
  if (sheet) return <Suspense fallback={<Loading />}><ClientCallSheetPage key={sheet[1]} callSheetId={sheet[1]} /></Suspense>;
  const req = /^\/requests\/([^/]+)\/?$/.exec(path);
  if (req) return <ClientRequestPage key={req[1]} requestId={req[1]} />;
  const brief = /^\/briefs\/([^/]+)\/?$/.exec(path);
  if (brief) return <ClientBriefPage key={brief[1]} briefId={brief[1]} />;
  const words = /^\/words\/([^/]+)\/?$/.exec(path); // Phase 5 (D139): the testimonial form, from the request note
  if (words) return <ClientTestimonialPage key={words[1]} noteId={words[1]} />;
  const proj = /^\/projects\/([^/]+)\/?$/.exec(path);
  if (proj) { const t = params.get("tab"); return <ClientProject key={proj[1]} projectId={proj[1]} tab={(t === "videos" || t === "documents" ? t : "overview") as ClientProjectTab} />; }
  const help = /^\/help(?:\/([a-z0-9-]+))?\/?$/.exec(path);
  if (help) return <Suspense fallback={<Loading />}><HelpScreen key={help[1] ?? ""} base="/help" slug={help[1]} /></Suspense>;
  if (/^\/settings\/delete-account\/?$/.test(path)) return <Suspense fallback={<Loading />}><DeleteAccountPage /></Suspense>; // Dec 16
  if (path.startsWith("/settings")) return <ClientSettings me={me} />;
  return <ClientHome />;
}

// The bare wranglerportal.com (D14, Oct 28): a holding page with Sign in.
function HoldingPage() {
  return (
    <SystemPage title="WranglerPortal" body="Sign in to your portal.">
      <a className="btn primary" href="https://app.wranglerportal.com/" style={{ width: "100%" }}>Sign in</a>
    </SystemPage>
  );
}

// sign.wranglerportal.com without a token: nothing to see.
function SignHostHome() {
  return (
    <SystemPage eyebrow="Wrangler Sign" title="Open the signing link from your email." body={<>Open the signing link from your email to review and sign your document. To check a signed copy, go to <a href="/verify" style={{ textDecoration: "underline" }}>sign.wranglerportal.com/verify</a>.</>} />
  );
}

