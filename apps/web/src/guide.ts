/**
 * Onboarding tour and user guide content (Phase 11). Pure data and storage
 * helpers, so the tour component and the Guide page stay thin and the whole
 * thing is testable without a DOM.
 */

export const TOUR_SEEN_KEY = 'studio.tourSeen';

type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = Pick<Storage, 'setItem' | 'removeItem'>;

/** Whether the onboarding tour has been completed or dismissed. */
export function tourSeen(storage: ReadStorage = window.localStorage): boolean {
  try {
    return storage.getItem(TOUR_SEEN_KEY) === '1';
  } catch {
    // No usable storage (private mode): never nag on every load.
    return true;
  }
}

export function markTourSeen(storage: WriteStorage = window.localStorage): void {
  try {
    storage.setItem(TOUR_SEEN_KEY, '1');
  } catch {
    /* storage unavailable; the tour simply shows again next load */
  }
}

/** Forget the tour state so it can run again (used by "Restart the tour"). */
export function resetTour(storage: WriteStorage = window.localStorage): void {
  try {
    storage.removeItem(TOUR_SEEN_KEY);
  } catch {
    /* ignore */
  }
}

export interface TourStep {
  /** Hash route to navigate to for this step; empty string stays put. */
  route: string;
  title: string;
  body: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    route: '#/posts',
    title: 'Welcome to Social Media Studio',
    body: 'This is your home base: every post you write lives here. Filter by status or campaign, search the text, and open any post to edit it. Let us walk you through the app - it takes about a minute.',
  },
  {
    route: '#/campaigns',
    title: 'Group posts into campaigns',
    body: 'A campaign groups related posts, like a product launch or a weekly series. Create one here, then use it as a filter on the Posts screen. Deleting a campaign never deletes its posts.',
  },
  {
    route: '#/posts',
    title: 'Start a draft',
    body: 'Back on Posts, click "New post" to open a draft in the writing workspace. If you already have posts, open any one of them, then continue the tour.',
  },
  {
    route: '',
    title: 'The writing workspace',
    body: 'This is where you write. Pick the target platforms and watch the per-platform character counts - they turn red when a platform\'s limit is exceeded. "Save version" keeps every draft in the version history, and you can restore any earlier version. Arabic and English both work: direction follows each line, or force it with the LTR/RTL buttons.',
  },
  {
    route: '',
    title: 'AI help, then schedule or publish',
    body: 'The assistant can correct, improve, review, explain or adapt your saved draft and offer alternatives. You accept or reject each suggestion - nothing changes without you. When the post is ready, move it to READY, schedule it for later or publish it now, then watch each delivery until it is published.',
  },
  {
    route: '#/analytics',
    title: 'Track everything in Analytics',
    body: 'Counts by status and platform, average post length and what is scheduled next: a quick health check of your whole pipeline.',
  },
  {
    route: '#/guide',
    title: 'You are all set',
    body: 'This Guide page has a short tutorial for every feature, and you can restart this tour from it whenever you like. Happy publishing!',
  },
];

export interface GuideSection {
  id: string;
  title: string;
  intro: string;
  steps: string[];
}

export const GUIDE_SECTIONS: GuideSection[] = [
  {
    id: 'write-a-post',
    title: 'Write a post',
    intro: 'Everything starts from the Posts screen.',
    steps: [
      'Click "New post". A draft opens in the writing workspace.',
      'Write your text. Arabic, English or mixed - the direction follows each line automatically, or force it with the LTR/RTL buttons.',
      "Pick the target platforms. The counter under the editor shows each platform's character limit and turns red when you go over; the API enforces the same limits.",
      'Click "Save version". Every save appends to the version history - older versions are never lost and can be restored.',
      'If someone (or another tab) changed the post while you edited, saving answers with a conflict: your text stays in the editor and you can load the latest version to compare.',
    ],
  },
  {
    id: 'campaigns',
    title: 'Organize with campaigns',
    intro: 'Campaigns group related posts so lists stay manageable.',
    steps: [
      'Open Campaigns and add one with a name and an optional goal.',
      'Assign new posts to a campaign when you create them from a filtered list.',
      'Use "Posts" on a campaign to see only its posts.',
      'Archive a campaign when it ends; restore it anytime. Deleting a campaign keeps its posts - they just lose the grouping.',
    ],
  },
  {
    id: 'ai-assistant',
    title: 'Use the AI assistant',
    intro:
      'The assistant works on the saved version of your draft and never changes anything by itself.',
    steps: [
      'Save your draft first - the assistant buttons stay disabled while there are unsaved changes.',
      'Pick an operation: Correct, Improve, Review, Explain, Alternatives, Adapt or Hashtags.',
      'Text suggestions appear next to your original with a word-level diff. Accept saves it as a new version, Reject drops it, Try again asks for another take.',
      'Review and Explain are read-only feedback. Alternatives can be accepted one by one.',
      'Hashtags suggests up to ten tags from the post (it keeps the ones you already wrote); "Add them to the post" appends them at the end.',
      'Accepted suggestions appear in the version history marked as AI - you can always restore the version before them.',
    ],
  },
  {
    id: 'schedule-publish',
    title: 'Schedule and publish',
    intro: 'Posts move through DRAFT, READY and SCHEDULED, optionally through approval.',
    steps: [
      'Mark a finished draft as READY. The API checks the content is non-empty, has a platform and fits every limit.',
      'To schedule: move to SCHEDULED with a date and time. The worker publishes it when the time comes. The form also shows a suggested best time - the hour you usually schedule for, once you have a few posts - and "Use" fills it in.',
      'To publish immediately: use "Publish now". Retrying after a network error is safe - the same request is replayed instead of publishing twice.',
      'You can move a post back to DRAFT to keep editing, or ARCHIVED to put it away.',
    ],
  },
  {
    id: 'media',
    title: 'Images on a post',
    intro: 'Attach a picture to the post you are writing.',
    steps: [
      'In the writing workspace, the Media section takes PNG, JPEG, WebP or GIF files up to 10 MB, or an MP4 video up to 100 MB and 15 minutes. Pick a file and it uploads straight away with a progress bar; the thumbnail, name and size appear under the button.',
      'The browser asks the API for a signature for that one upload, then sends the file straight to Cloudinary free tier. The photo never passes through the API, no storage secret reaches the page, and there is no unsigned preset to configure. A large photo is scaled down in the browser first, so a phone picture uploads quickly.',
      'Remove deletes the attachment from the post. The stored file is left in place, so nothing is lost by accident.',
      'If the server has no Cloudinary keys it says so instead of pretending the image was saved; tests and CI use a local mock.',
    ],
  },
  {
    id: 'approval',
    title: 'Approval flow',
    intro: 'A second pair of eyes before anything goes out.',
    steps: [
      'From READY, choose "Request approval" to put the post in PENDING_APPROVAL. Add a note if the reviewer needs context.',
      'A pending post is locked: it cannot be edited or scheduled until the round ends.',
      'As the reviewer, choose "Approve" (the post becomes APPROVED and can be scheduled or published), "Request changes" (back to DRAFT with your note kept) or "Withdraw" if you were the one who asked.',
      'The workspace shows when the post entered the round, when it was approved, and the latest reviewer note. Scheduling without approval is still allowed - the round is optional.',
    ],
  },
  {
    id: 'deliveries',
    title: 'Follow deliveries',
    intro: 'Each platform gets its own delivery with its own state.',
    steps: [
      'While a delivery is pending or waiting to retry, the status refreshes itself every few seconds.',
      'Temporary failures retry automatically with backoff until the attempt budget is spent.',
      'A failed delivery can be retried by hand with "Retry now".',
      'An ambiguous delivery - the platform\'s answer was lost - has "Check outcome", which asks the platform before posting again, so nothing is published twice.',
      'A platform that is not configured (for example a missing LinkedIn token) fails permanently and says so; set the credential and retry.',
    ],
  },
  {
    id: 'templates',
    title: 'Start from a template',
    intro: 'Templates give you a proven post structure instead of a blank page.',
    steps: [
      'Open Templates in the top bar and pick the format you need (launch, technical tip, weekly recap, thank you, hiring, and an Arabic launch template).',
      'Click "Use template": a new draft opens with the text and target platforms already set.',
      'Replace the bracketed parts and adjust the platforms and time as usual.',
      'Templates are plain text - edit anything; the draft is yours from the start.',
    ],
  },
  {
    id: 'calendar',
    title: 'Plan with the calendar',
    intro: 'See every scheduled post on a monthly grid.',
    steps: [
      'Open Calendar in the top bar. Each scheduled post appears on its day with its time and platforms.',
      'Drag a post to another day to reschedule it; the time of day stays the same.',
      'Use the arrows to change month and Today to come back.',
      'A post that is already publishing cannot be moved - the calendar says so if you try.',
      'To schedule a new post, write it and set SCHEDULED with a date in the writing workspace; it shows up here right away.',
    ],
  },
  {
    id: 'analytics',
    title: 'Read the analytics',
    intro: 'A quick overview computed from your recent posts.',
    steps: [
      'See how many posts are in each status and on each platform.',
      'Check the average post length and how many drafts exceed a platform limit.',
      'Review the next scheduled posts so nothing goes out by surprise.',
    ],
  },
  {
    id: 'weekly-summary',
    title: 'Weekly summary',
    intro: 'A short recap in your Telegram chat.',
    steps: [
      'Analytics has a "Send me this week\'s summary" button. It counts the past seven days from your own data: posts written, what was published per platform, failed deliveries, posts waiting for approval and what is scheduled ahead.',
      'It goes to the same Telegram chat the bot publishes to, so nothing new to set up: the bot token and chat id already in the environment are enough.',
      'Pressing it twice in the same week reuses the same request key, so a repeat does not create a second message. If Telegram is not configured the card says so instead of pretending it sent.',
    ],
  },
  {
    id: 'tour',
    title: 'The tour and this guide',
    intro: 'This page is always here from the Guide link in the top bar.',
    steps: [
      'New users get a guided tour on their first visit.',
      'Use "Restart the tour" above to run it again anytime.',
      'The same tutorials live in docs/user-guide.md in the repository for reference outside the app.',
    ],
  },
];
