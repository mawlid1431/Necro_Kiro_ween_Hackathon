import type { Metadata } from "next";
import { LegalPage } from "@/components/layout/LegalPage";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "What Necro stores, why, who processes it, and how to delete it.",
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" updated="December 20, 2026">
      <p>
        Necro (necro.malitos.tech) is an RSS reader that summarises articles with AI and helps you share them. It is made
        by Mowlid Haibe and Arsikin Samaeng. This page explains
        what we store, why, and how you can delete it. We do not sell your data and we show no ads.
      </p>

      <h2>What we store</h2>
      <ul>
        <li><strong>Your account:</strong> your name, email address and profile picture from the sign-in provider (Clerk).</li>
        <li><strong>Your reading:</strong> the feeds you add, the articles fetched from them, what you read or star, your interests and settings.</li>
        <li><strong>AI results:</strong> article summaries and scores (Séance), the social-post drafts you create (Resurrect) and your writing-voice profile if you set one.</li>
        <li><strong>MCP keys:</strong> stored only as a one-way hash, so we cannot show them again. For each key we also keep its name, access level, expiry, when it was last used and how many calls it made each day (shown on your dashboard).</li>
        <li>
          <strong>Connected apps</strong> (for example ChatGPT or Claude, if you sign in to them with Necro): the app&apos;s
          name and address, the access you chose, expiry and last use. Their tokens are stored only as one-way hashes.
        </li>
        <li><strong>Posts made by an AI assistant</strong> are marked as such, with the key or connection that made them, so you can always see who posted what.</li>
        <li>
          <strong>Connected social accounts</strong> (LinkedIn, X, Instagram, TikTok, YouTube), only if you connect them: the account
          id, name and picture, and the access tokens the platform gives us, which are stored encrypted (AES-256-GCM) and
          never sent to your browser. We keep a record of each post you publish or schedule from Necro (status, link, and the
          choices you made for it, such as a video&apos;s title or audience).
        </li>
        <li>
          <strong>Images and videos for posts</strong>, including videos your AI assistant makes with Necro: stored only
          for as long as a post needs them (see &quot;How long we keep it&quot;). Necro reads each video&apos;s technical
          details (size, length, shape, frame rate, sound and format) to check it meets each platform&apos;s rules before
          it is posted. It does not analyse who or what is in your videos.
        </li>
        <li>
          <strong>Your public profile</strong> in the Circle, only if you turn it on: your display name, picture, short
          bio and the posts you published through Necro, visible to other Necro users. Never your drafts, reading or email.
        </li>
        <li>
          <strong>Analytics for your connected accounts</strong>, only for accounts you connect and only from your own
          account: daily totals (such as views, reach, likes, comments, shares and followers) and the numbers for each of
          your own posts or videos (title or caption, link, publish date and its counts). The exact numbers per platform are
          listed below. They are shown only to you.
        </li>
      </ul>

      <h2>How we use it</h2>
      <ul>
        <li>To run the reader: fetch your feeds, show new articles and keep your read state.</li>
        <li>To create the AI summaries, answers and drafts you ask for.</li>
        <li>
          To answer your AI assistant over MCP, only with the access you granted and only while that key or connection is
          active. With <strong>read only</strong> it can see your feeds, articles, drafts and scheduled posts (your
          Witching Hour calendar) but change nothing. With <strong>read and write</strong> it can also upload images and
          videos you give it, and draft, schedule, edit or delete posts, after you approve each one in the chat.
        </li>
        <li>
          To post to a connected social account <strong>only when you ask</strong>: when you press Post now, when a post
          you scheduled is due, or when you approve a post your AI assistant prepared. Necro never reads your social feed,
          messages or contacts, and never posts on its own.
        </li>
        <li>
          To show your <strong>Analytics</strong> page (Dashboard → Analytics): how your own posts and accounts perform,
          as charts, totals and a top-posts list. Necro refreshes these numbers about once an hour and when you open the
          page. They are never shown to other users, never sold, never used for ads and never sent to AI providers. If you
          connect an AI assistant with read access, it can read your analytics too.
        </li>
      </ul>

      <h2>Who processes your data</h2>
      <ul>
        <li><strong>Clerk</strong> (sign-in), <strong>Convex</strong> (database) and <strong>Vercel</strong> (hosting, and making the videos your AI assistant asks Necro to create).</li>
        <li>
          <strong>Cloudinary</strong>, and <strong>ImageKit</strong> as a backup when Cloudinary is full or unavailable,
          hold the images and videos for your posts while they wait to be posted. Each file sits in a folder only your
          account can use, and is deleted from them once it is no longer needed.
        </li>
        <li>
          <strong>AI providers</strong> (Groq, Google Gemini, OpenRouter) receive article text to produce summaries, answers
          and drafts. Your writing-voice samples are never sent to providers that may train on prompts, and Private mode
          in Settings keeps every AI task away from them.
        </li>
        <li>
          <strong>LinkedIn, X and Instagram</strong> receive the post you publish (its text and any image or video),
          through their official APIs, under their own privacy policies. For an Instagram Reel, Instagram fetches the
          video from its temporary storage link.
        </li>
        <li>
          <strong>Instagram (Meta)</strong>: for a connected professional account, Necro also reads, for your own account
          and posts only, reach, views, profile visits, likes, comments, saves, shares, total interactions and your follower
          count, through the Instagram API&apos;s insights.
        </li>
        <li>
          <strong>LinkedIn</strong>: once you allow analytics, Necro also reads, for your own posts only, impressions,
          members reached, reactions, comments and reshares. LinkedIn grants this access separately from posting, so you
          may be asked to allow it on its own.
        </li>
        <li>
          <strong>TikTok</strong>: if you connect an account, Necro reads its open id, display name and picture, and, each
          time you post, the settings TikTok shows on the post screen (which audiences your account allows, whether comments,
          Duet and Stitch are turned off, and the longest video it accepts). Necro uploads to it only the videos you post or
          schedule yourself (or approve in your AI assistant), with the caption, audience, interaction settings, commercial
          disclosure and AI-generated label you chose. If you allow analytics, Necro also reads the list of your own public
          videos (title, description, cover image, link, date, and their views, likes, comments and shares) and your account
          totals (followers, likes and video count) to show them on your Analytics page. Necro never reads your messages or
          other people&apos;s videos, and never edits or deletes your posts. You can disconnect in Settings at any time, which deletes the stored tokens, and you
          can also remove Necro from your TikTok app&apos;s security settings. TikTok&apos;s own terms apply:{" "}
          <a href="https://www.tiktok.com/legal/page/global/terms-of-service/en" target="_blank" rel="noopener noreferrer">
            TikTok Terms of Service
          </a>{" "}
          and{" "}
          <a href="https://www.tiktok.com/legal/page/global/privacy-policy/en" target="_blank" rel="noopener noreferrer">
            TikTok Privacy Policy
          </a>
          .
        </li>
        <li>
          <strong>YouTube (Google)</strong>: if you connect a channel, Necro reads its id, name, handle and picture through
          the YouTube API Services to show which channel is connected, and uploads to it only the videos you post or
          schedule yourself (or approve in your AI assistant), with the title, description and privacy you chose. If you
          allow analytics, Necro also reads, through the YouTube Analytics API (read-only), your channel&apos;s views,
          likes, comments, shares, watch time and subscribers gained or lost, plus the list of your own uploads with their
          counts. Necro never edits or deletes your existing videos. Necro&apos;s use of
          information received from Google APIs adheres to the{" "}
          <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener noreferrer">
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements. You can disconnect in Settings at any time, which deletes the stored
          tokens, and you can also remove Necro&apos;s access from your{" "}
          <a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer">
            Google account permissions
          </a>
          . YouTube&apos;s own terms apply:{" "}
          <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">
            YouTube Terms of Service
          </a>{" "}
          and{" "}
          <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">
            Google Privacy Policy
          </a>
          .
        </li>
        <li>
          <strong>Your AI assistant&apos;s provider</strong> (for example Kiro, Anthropic, OpenAI or Cursor) receives what
          your assistant reads from Necro once you connect it, under that provider&apos;s own privacy policy. Necro sends
          nothing to them until you create a key or approve a connection.
        </li>
      </ul>

      <h2>How long we keep it</h2>
      <ul>
        <li>Read, unstarred articles older than 90 days are deleted automatically every day.</li>
        <li>
          <strong>Images and videos for posts</strong> are deleted from Necro and from its storage (Cloudinary or
          ImageKit) as soon as the post has gone out to every account it was for, or when you cancel it. Until then they
          are kept: while a post is scheduled; for 7 days after a post fails, so you can retry it; for 14 days on a draft
          you have not touched; and for 24 hours if you uploaded one and never used it. Keep your own copy: Necro is not a
          backup. The copy on each social platform stays under that platform&apos;s rules.
        </li>
        <li>
          Disconnecting a social account deletes its stored tokens straight away, and its analytics shortly after. You can
          also remove Necro&apos;s access in that platform&apos;s own settings.
        </li>
        <li>Analytics are kept while the account stays connected, so you can compare over time (up to about two years).</li>
        <li>
          <strong>Deleting your account</strong> (Settings → Your data) deletes everything you own in Necro: feeds,
          articles, summaries, drafts, voice profile, keys and their usage counts, connected apps, connected accounts and
          their analytics.
        </li>
        <li>Deleting a revoked MCP key (Settings → MCP keys) removes it and its usage counts for good.</li>
      </ul>

      <h2>Your choices</h2>
      <ul>
        <li>Export your feeds as OPML at any time, turn on Private mode, revoke or delete MCP keys, disconnect apps and social accounts, or delete your account.</li>
        <li>
          Necro uses only the cookies needed to keep you signed in. Small preferences, such as light or dark mode, are
          kept in your own browser&apos;s storage and never sent to us. No advertising or tracking cookies.
        </li>
      </ul>

      <h2>Contact</h2>
      <p>
        Questions or requests: open an issue on{" "}
        <a href="https://github.com/mawlid1431/Necro_Kiro_ween_Hackathon/issues">GitHub</a>.
      </p>
    </LegalPage>
  );
}
