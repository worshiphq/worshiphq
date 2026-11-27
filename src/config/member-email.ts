/**
 * Churches outside Ghana: SMS is paused for now (there is no way for them to buy credits yet), so what a church would
 * have texted goes to members by email instead. Email is limited, so these caps keep it fair and keep room for
 * sign-in codes and receipts. WorshipHQ's email senders together allow about 400 a day (Brevo 300 + Resend 100).
 */
export const SMS_PAUSED_OUTSIDE_GHANA = true;
/** Emails one church may send to its members in a day (UTC). */
export const MEMBER_EMAILS_PER_CHURCH_PER_DAY = 30;
/** Emails all churches outside Ghana may send to their members in a day, together. */
export const MEMBER_EMAILS_ALL_CHURCHES_PER_DAY = 100;
/** Emails left untouched for sign-in codes, receipts and notices. Church emails stop when only this many remain today. */
export const EMAIL_KEPT_FOR_ESSENTIALS = 150;
