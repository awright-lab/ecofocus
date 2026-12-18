"use client";

import { Tab, TabGroup, TabList, TabPanel, TabPanels } from "@headlessui/react";
import { useSearchParams } from "next/navigation";
import { useEffect, type ReactNode } from "react";

const tabClassName =
  "-mb-px border-b-2 border-transparent px-1 py-2.5 text-sm font-semibold text-slate-600 hover:border-emerald-300 hover:text-emerald-950 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-tealbrand-700 data-[selected]:border-emerald-700 data-[selected]:text-emerald-950";

export function TeamInvitationTabs({ invite, activity }: { invite: ReactNode; activity: ReactNode }) {
  const searchParams = useSearchParams();
  const activitySelected = searchParams.get("invites") === "activity";
  const linkedInvite = activitySelected ? searchParams.get("invite") : null;

  useEffect(() => {
    if (!linkedInvite) return;

    // The browser may try the fragment while the activity panel is still hidden.
    const frame = window.requestAnimationFrame(() => {
      const card = document.getElementById(`team-invite-${linkedInvite}`);
      card?.scrollIntoView({ block: "nearest" });
      card?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [linkedInvite]);

  function changeTab(index: number) {
    const url = new URL(window.location.href);
    url.searchParams.set("invites", index === 1 ? "activity" : "new");
    url.searchParams.delete("invite");
    if (url.hash.startsWith("#team-invite-")) url.hash = "team-invitations";
    window.history.replaceState(null, "", url);
  }

  return (
    <TabGroup selectedIndex={activitySelected ? 1 : 0} onChange={changeTab}>
      <TabList aria-label="Team invitations" className="flex flex-wrap gap-x-4 border-b border-slate-200">
        <Tab className={tabClassName}>Invite teammate</Tab>
        <Tab className={tabClassName}>Invite activity</Tab>
      </TabList>
      <TabPanels className="pt-4">
        <TabPanel unmount={false}>{invite}</TabPanel>
        <TabPanel unmount={false}>{activity}</TabPanel>
      </TabPanels>
    </TabGroup>
  );
}
