// An admin can suspend a customer (admin console → Users). The API then answers
// every sign-in, token refresh and request for that account with
// { code: "ACCOUNT_SUSPENDED" }. Whichever call sees it first reports it here;
// components/common/SuspendedNotice.jsx listens and shows the notice.

export const SUSPENDED_CODE = "ACCOUNT_SUSPENDED";
export const SUSPENDED_EVENT = "aifagen:account-suspended";

export function reportSuspended() {
  window.dispatchEvent(new Event(SUSPENDED_EVENT));
}
