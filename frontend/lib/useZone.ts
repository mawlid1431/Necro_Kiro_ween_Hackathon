"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@backend/convex/_generated/api";
import { browserZone, validZone } from "@/lib/zone";

/** The zone every date in the app is shown and entered in: the profile's time zone, else the browser's. Never UTC by accident. */
export function useTimeZone(): string {
  const me = useQuery(api.users.me);
  const [browser] = useState(browserZone);
  return validZone(me?.timezone) ?? browser;
}
