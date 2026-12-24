"use client";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { addStaffPasskeyAction, chooseStaffPasswordAction, finishStaffPasswordAction } from "../../actions";
import { StaffSetUp } from "../../set-up-form";

const WORDS = { title: COPY.setUpTitle, lede: COPY.setUpLede, unsupported: COPY.addUnsupported, gone: COPY.linkNoGood, out: { href: "/staff/sign-in", label: COPY.toSignIn } };

/** The set-up from a link: its token, which every press sends back, and its hash, or null when it can't be used. */
export function LinkSetUp({ token, link }: { token: string; link: string | null }) {
  return <StaffSetUp context={link} words={WORDS} acts={{
    add: (response) => addStaffPasskeyAction(token, response),
    choose: (password, again) => chooseStaffPasswordAction(token, password, again),
    finish: (code) => finishStaffPasswordAction(token, code),
  }} />;
}
