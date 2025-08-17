import React, { useState } from "react";

import { cn } from "@/lib/utils";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import "./tabs.css";

interface HomeTabs {
  activeTab?: string;
  onTabChange?: (value: string) => void;
}

const HomeTabs: React.FC<HomeTabs> = ({ activeTab = "vcs", onTabChange }) => {
  const [activeTabState, setActiveTabState] = useState(activeTab);

  const handleTabChange = (value: string) => {
    setActiveTabState(value);
    if (onTabChange) {
      onTabChange(value);
    }
  };

  return (
    <>
      {/* Mobile Header - visible on small screens */}
      <div className="block sm:hidden mb-4">
        <div className="w-full flex items-center justify-center px-4 py-3 bg-black/30 border border-[rgba(255,255,255,0.1)] rounded-lg">
          <span className="pixel-font text-accent">AI VCs</span>
        </div>
      </div>

      {/* Desktop Tabs - hidden on small screens */}
      <Tabs
        defaultValue={activeTabState}
        onValueChange={handleTabChange}
        className="hidden sm:block w-full gap-0"
        value={activeTabState}
      >
        <div className="relative border-b border-[rgba(255,255,255,0.1)]">
          <TabsList className="flex h-12 w-full justify-center gap-0 bg-transparent p-0">
            <TabsTrigger
              value="vcs"
              className={cn(
                "text-primary relative flex-1 max-w-xs bg-transparent px-4 pb-2",
                "data-[state=active]:text-accent border-none transition-all duration-200",
              )}
            >
              <span className="pixel-font text-sm">AI VCs</span>
              {activeTabState === "vcs" && (
                <div className="bg-accent absolute bottom-[-1px] left-0 h-[3px] w-full" />
              )}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="vcs" className="mt-4">
          {/* Content for AI VCs tab */}
        </TabsContent>
      </Tabs>
    </>
  );
};

export default HomeTabs;