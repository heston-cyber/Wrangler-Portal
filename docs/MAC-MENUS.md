# The Mac app's menus (C-094, Dec 22)

In the Mac app (`window.wranglerDesktop`), long menus put related rows behind one row with a side menu. The website and
the phone keep every row in the menu, in the same order as before. `MenuGroup` in `src/ui/kit.tsx` does both.

Rows marked ▸ open to the side. A menu with seven rows or fewer isn't grouped.

| Menu | Rows in the Mac app |
|---|---|
| A video's ⋯ (its page) | Share… · Copy link · Upload a new version · Download ▸ (Original, 1080p) · Approve final… · Add to Delivery… · **Name and place** ▸ (Rename, Open the project, Move to project ▸, Add to the register…) · **For the edit** ▸ (Copy next render name, Start timecode…, Reveal in Finder, Download Resolve markers) · Keyboard shortcuts · Delete video |
| Player settings | Speed ▸ · Picture ▸ · Show note drawings · Keyboard shortcuts |
| Filter and sort notes | Show ▸ · Type ▸ · Sort ▸ · Reset |
| Review: view options | Grid / List · Show ▸ · Sort inside groups ▸ · Show details… · Approve final buttons |
| Tasks: Filter | Open or all ▸ · Who it's for ▸ · Priority ▸ · Label ▸ · Clear the filter |
| Quick add: More | Description · Attachment · Sub-tasks · **People** ▸ (Assign to, Who sees it) · **Add a field** ▸ (Date, Deadline, Priority, Reminders, Labels) · Save as template · Customize quick add |
| Notes: which notes | All notes · Only me · Team · Folders ▸ · Tags ▸ |
| Projects: Filter | Every client · Not attached to a client · Client ▸ · Things not attached yet |
| + New / Create | **Sales and money** ▸ (Invoice, Proposal, Quote, Contract) · **Production** ▸ (Shoot, Call sheet, Briefing) · Client · Task · Calendar event |
| Production's Create | **Creative** ▸ (Creative doc, Canvas, Mood board, Location, Brand kit) · **Pre-production** ▸ (Shot list, Call sheet, Briefing) · **On the shoot** ▸ (Shoot, Packing list) · Delivery |
| Right-click on an item, over eight rows (tasks) | Open · **Share** ▸ (Share, Copy link, other links) · Select · Mark done · **Edit** ▸ (Rename, Status, Assign, Date, Priority) · Move to… · Delete |
| Canvas and the document builder | Grouped already (Stroke, Background, Stroke style, Arrange; Text, List, Align, Colour, Decoration, Turn into) |

How they behave there (`src/ui/deskMenus.ts`): pointing at a menu's button opens it, and it closes when the pointer
leaves; a click on the button or inside keeps it open; right-click menus open that way; Escape closes; a press outside
only closes it, and nothing under that press reacts. Rows crossed on the way to a side menu don't close it.
