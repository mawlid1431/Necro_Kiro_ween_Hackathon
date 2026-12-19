import type { Metadata } from "next";
import { LegalPage } from "@/components/layout/LegalPage";

export const metadata: Metadata = {
  title: "Terms of Service",
  description: "The rules for using Necro.",
};

export default function TermsPage() {
  return (
    <LegalPage title="Terms of Service" updated="December 20, 2026">
      <p>
        These terms apply to Necro at necro.malitos.tech, made by Mowlid Haibe and Arsikin Samaeng. By using
        Necro you agree to them. Our{" "}
        <a href="/privacy">Privacy Policy</a> explains how we handle your data, and our{" "}
        <a href="/code-of-conduct">Code of Conduct</a> explains how to treat other people when you use it.
      </p>

      <h2>The service</h2>
      <p>
        Necro lets you follow RSS and Atom feeds, read articles, get AI summaries, create social-post drafts, connect your
        own social accounts to post or schedule posts, images and videos to them, see analytics for those accounts, and
        connect AI assistants (such as Kiro, Claude, Cursor, Grok or ChatGPT) through its
        MCP server, with a personal key or by signing in with Necro. It is free and provided as is. We
        may change or stop features, and we apply fair-use limits (for example on AI requests and posts per hour).
      </p>

      <h2>Your account</h2>
      <ul>
        <li>Keep your sign-in and your MCP keys private. You are responsible for activity on your account, including what an AI assistant does with a key or connection you created.</li>
        <li>Revoke a key or disconnect an app as soon as you no longer use it, or if you think it was exposed.</li>
        <li>You can delete your account at any time in Settings.</li>
      </ul>

      <h2>Your content and posts</h2>
      <ul>
        <li>
          Feeds and articles belong to their publishers. Necro shows them for your personal reading and links to the
          original. Respect the publishers&apos; rights when you share.
        </li>
        <li>
          AI summaries and drafts can be wrong. Check them before you rely on them or publish them. You are responsible for
          what you post.
        </li>
        <li>
          Posts to LinkedIn, X, Instagram, TikTok or YouTube are published only when you press Post now, when a post you
          scheduled is due, or when you approve a post your AI assistant prepared. They go out under your own account and
          must follow that platform&apos;s terms and community rules. Necro refuses to send exactly the same post (same
          caption and media) to the same account twice. If you send the same video to an account again with a new
          caption, Necro warns you first and lets you decide, because platforms can treat repeats as spam.
        </li>
        <li>
          Before a post is scheduled, and again before it is sent, Necro checks it against the platform&apos;s rules (for
          a video: size, length, shape, frame rate, sound and format). A problem the platform would refuse stops the post
          with the reason and how to fix it; other problems show as warnings. The platform can still refuse a post for its
          own reasons, and Necro then shows its answer and keeps the post so you can retry it.
        </li>
        <li>
          Necro stores your images and videos only until the post has gone out, then deletes them (see the{" "}
          <a href="/privacy">Privacy Policy</a>). Keep your own copy.
        </li>
        <li>
          Only post videos, images and music you have the right to share. Disclose paid partnerships and promotion of your
          own business truthfully, and label videos made with AI when the platform asks you to.
        </li>
        <li>
          <strong>TikTok:</strong> by posting or scheduling a video to TikTok you agree to TikTok&apos;s{" "}
          <a href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank" rel="noopener noreferrer">
            Music Usage Confirmation
          </a>
          , and for branded content also its{" "}
          <a href="https://www.tiktok.com/legal/page/global/bc-policy/en" target="_blank" rel="noopener noreferrer">
            Branded Content Policy
          </a>
          . Necro saves the choices you make (audience, comments, Duet, Stitch, disclosure) and posts with exactly those.{" "}
          <strong>YouTube:</strong> uploads follow the{" "}
          <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">
            YouTube Terms of Service
          </a>
          .
        </li>
        <li>
          Until Necro passes a platform&apos;s app review, that platform may keep posts made through Necro private (for
          example YouTube keeps uploads private). Until then TikTok only accepts posts set to &quot;Only me&quot; from a
          private TikTok account, and Necro warns you if you choose another audience. You can change a post&apos;s
          audience later in the platform&apos;s own app.
        </li>
      </ul>

      <h2>Analytics</h2>
      <ul>
        <li>
          The Analytics page shows numbers for the LinkedIn, Instagram, TikTok and YouTube accounts you connect and allow,
          read from each platform&apos;s official API. You only ever see your own accounts, never anyone else&apos;s.
        </li>
        <li>
          Numbers come from the platforms and can be late, incomplete or changed by them. A metric a platform does not
          give shows as &quot;Not available&quot;: Necro never estimates or invents numbers.
        </li>
        <li>
          You can stop analytics for an account at any time by disconnecting it in Settings, which deletes its stored
          analytics. The platforms&apos; own terms apply to this data, including the{" "}
          <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener noreferrer">
            Google API Services User Data Policy
          </a>{" "}
          for YouTube.
        </li>
      </ul>

      <h2>AI assistants (MCP)</h2>
      <ul>
        <li>
          An AI assistant connected with read-only access can read your Necro data, including your scheduled posts, but
          cannot change anything. With read-and-write access it can also add feeds, upload images and videos, and post,
          schedule, edit or delete posts on your connected accounts, within the same rules and limits as the app (the same
          checks for each platform, and no duplicate posts). Posting, scheduling, and editing or deleting a scheduled post need your yes in the
          chat first.
        </li>
        <li>Check what your assistant proposes before you approve it. Its provider&apos;s own terms apply to how it works and what it does with your data.</li>
        <li>
          A video your assistant makes with Necro is AI-generated: you are responsible for what it shows and says, the
          same as for anything else you post, and you should turn on the platform&apos;s AI-generated label when it
          offers one.
        </li>
        <li>Read-and-write keys and connections expire after 90 days. We may limit or revoke access that harms Necro or other people.</li>
      </ul>

      <h2>Acceptable use</h2>
      <p>
        Our <a href="/code-of-conduct">Code of Conduct</a> is part of these terms. In short:
      </p>
      <ul>
        <li>Do not use Necro to break the law, spam, harass, or post content you have no right to share.</li>
        <li>Do not try to break, overload or get around the security or limits of Necro or the services it connects to, including the MCP server&apos;s rate limits.</li>
        <li>Do not share your keys, or use Necro to post automatically on behalf of people who have not agreed to it.</li>
        <li>We may suspend accounts that break these rules.</li>
      </ul>

      <h2>Open source</h2>
      <p>
        Necro&apos;s source code is published under the{" "}
        <a href="https://github.com/mawlid1431/Necro_Kiro_ween_Hackathon/blob/main/LICENSE">MIT License</a>.
      </p>

      <h2>No warranty</h2>
      <p>
        Necro is provided &quot;as is&quot;, without warranty of any kind. To the extent the law allows, we are not liable
        for any loss arising from your use of it, including lost data or posts.
      </p>

      <h2>Changes and contact</h2>
      <p>
        We may update these terms and will change the date above when we do. Questions: open an issue on{" "}
        <a href="https://github.com/mawlid1431/Necro_Kiro_ween_Hackathon/issues">GitHub</a>.
      </p>
    </LegalPage>
  );
}
