import type { Metadata } from "next";
import { LegalPage } from "@/components/layout/LegalPage";

export const metadata: Metadata = {
  title: "Code of Conduct",
  description: "How to treat people, platforms and content when you use Necro.",
};

export default function CodeOfConductPage() {
  return (
    <LegalPage title="Code of Conduct" updated="December 20, 2026">
      <p>
        Necro helps you read, write and post to your own social accounts, often with an AI assistant. Everything you post
        through Necro goes out under your name and reaches real people. This code applies to everyone who uses Necro,
        including in the Circle and through an AI assistant connected to Necro. It is part of our{" "}
        <a href="/terms">Terms of Service</a>.
      </p>

      <h2>Be respectful</h2>
      <ul>
        <li>Treat people the way you would face to face. Disagree with ideas, not with the person.</li>
        <li>
          No harassment, bullying, threats or hate. That includes attacks on anyone for their race, ethnicity, religion,
          nationality, gender, sexual orientation, disability, age or appearance.
        </li>
        <li>No sexual content involving minors, ever. We report it to the authorities.</li>
        <li>Do not share someone else&apos;s private information (address, phone number, private messages) without their consent.</li>
      </ul>

      <h2>Be honest</h2>
      <ul>
        <li>Do not pretend to be another person, brand or organisation, or suggest they endorse you when they do not.</li>
        <li>
          Label AI-generated videos and images when the platform asks you to, and do not use AI to make realistic fake
          content about real people.
        </li>
        <li>Disclose paid partnerships and promotion of your own business truthfully.</li>
        <li>Check AI summaries and drafts before you post them. Do not spread claims you know are false.</li>
      </ul>

      <h2>Respect other people&apos;s work</h2>
      <ul>
        <li>Articles belong to their publishers. Link to the original and quote, rather than copying whole articles.</li>
        <li>Only post videos, images and music you made or have the right to use.</li>
      </ul>

      <h2>No spam or manipulation</h2>
      <ul>
        <li>
          Do not flood platforms with repeated or near-identical posts. Necro warns you when the same video is going to an
          account again: take that warning seriously.
        </li>
        <li>No fake engagement, follow-for-follow schemes, misleading links or clickbait that hides what a link really is.</li>
        <li>
          Only connect accounts you own or are allowed to manage, and never post automatically for people who have not
          agreed to it.
        </li>
      </ul>

      <h2>Use automation and AI assistants responsibly</h2>
      <ul>
        <li>You are responsible for what your AI assistant does with the key or connection you gave it. Approve each post yourself.</li>
        <li>Keep your keys private, and revoke any key or connection you no longer use.</li>
        <li>
          Do not try to get around Necro&apos;s limits, checks or security, or those of the platforms you post to. Follow
          each platform&apos;s own community rules as well as this code.
        </li>
      </ul>

      <h2>Reporting a problem</h2>
      <p>
        If you see content shared through Necro that breaks this code, or you find a security problem, tell us by opening
        an issue on{" "}
        <a href="https://github.com/mawlid1431/Necro_Kiro_ween_Hackathon/issues">GitHub</a>. Please do not post personal
        details or security details publicly in the issue: say that you need to share them privately, and we will reply.
        Content posted on LinkedIn, X, Instagram, TikTok or YouTube can also be reported directly on that platform.
      </p>

      <h2>What happens if the code is broken</h2>
      <p>
        Depending on how serious it is, we may warn you, hide your public Circle profile, revoke your MCP keys and
        connected apps, or suspend your account. Illegal content may be reported to the authorities. We try to be fair, and
        you can ask us to review a decision by opening an issue.
      </p>
    </LegalPage>
  );
}
