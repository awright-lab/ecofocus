"use client";

import { Tab, TabGroup, TabList, TabPanel, TabPanels } from "@headlessui/react";
import type { ReactNode } from "react";

const tabClassName =
  "-mb-px border-b-2 border-transparent px-1 py-2.5 text-sm font-semibold text-slate-600 hover:border-emerald-300 hover:text-emerald-950 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-tealbrand-700 data-[selected]:border-emerald-700 data-[selected]:text-emerald-950";

export function TeamInvitationTabs({ invite, activity }: { invite: ReactNode; activity: ReactNode }) {
  return (
    <TabGroup>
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
