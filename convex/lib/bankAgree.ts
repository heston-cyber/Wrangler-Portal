// What the owner agrees to before a bank is connected (Heston, Dec 22: "Let's do the I agree step then"). A new wording needs
// a new version: everyone is then asked again. Which version, who and when is kept in moneySettings.bankAgreed and Activity.
export const BANK_AGREE = {
  version: "2026-12-22",
  text: "I agree that WP gets my accounts' names, types, last four digits, balances and transactions from my bank through Plaid, and keeps them in Budget until I remove them.",
  privacy: "https://wranglerportal.com/privacy",
  plaidPrivacy: "https://plaid.com/legal/#end-user-privacy-policy",
} as const;
