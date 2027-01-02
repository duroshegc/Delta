import type { Metadata } from "next";
import { Email, Policy } from "@/components/policy";
import { OPERATOR } from "@/lib/site";
import { DeleteAccountForm } from "./delete-account-form";

export const metadata: Metadata = {
  title: "Delete your account | Delta",
  description: "Delete your Delta account and data, with or without the app.",
};

export default function DeleteAccountPage() {
  return (
    <Policy title="Delete your Delta account">
      <p>You can delete your account with Delta, run by {OPERATOR}, in three ways. Deletion cannot be undone.</p>
      <p><strong>Do you have Delta Plus or Pro?</strong> Deleting your account does not cancel it. Cancel it first in the <a href="https://apps.apple.com/account/subscriptions">App Store</a> or <a href="https://play.google.com/store/account/subscriptions?package=app.crosswirex.delta">Google Play</a>, or it goes on costing money.</p>
      <h2>On this page</h2>
      <DeleteAccountForm />
      <h2>In the app</h2>
      <p>Open Settings, tap Delete account and enter your password.</p>
      <h2>By email</h2>
      <p>If you cannot sign in, write to <Email subject="Delete my Delta account" /> from the address of your account. We will check that it is yours and delete it within 30 days. You can also ask us to delete only some of your data, or to take you off the waitlist.</p>
      <h2>What is deleted</h2>
      <p>Straight away: your name, email address, password, profile, photos, location, likes, matches, chats, invitations to calls, pictures from the camera check that our team has not confirmed, blocks, settings, phone identifiers and activity. Unused delts are lost. If you were reported, see below.</p>
      <h2>What we keep</h2>
      <ul>
        <li>Purchases, subscriptions, delts entries and call times, without your name or email address, for our accounts and as long as tax and accounting law requires.</li>
        <li>Reports, with the texts of the chats they are about, as long as needed to protect members or for legal claims.</li>
        <li>If someone reported you: a locked copy of who you were (name, email address, phone number, date of birth, city, profile texts, and the IP addresses you signed in from), your profile photos and videos, a picture from the camera check if our team confirmed nudity, and what you sent in reported chats. Only our safety team can open it. We delete it 30 days after the report is settled, or within a day if we dismiss it.</li>
        <li>If we had to report something to the National Center for Missing &amp; Exploited Children (NCMEC): the same and your other chats, for a year after that, as US law requires.</li>
        <li>Usage data and crash reports, which carry no name, email address or account number, for up to 14 months.</li>
        <li>Server logs, for a short time until newer entries replace them.</li>
      </ul>
    </Policy>
  );
}
