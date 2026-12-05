"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";

import { Dashboard } from "@/components/Dashboard";
import { DemoEngine } from "@/lib/demo/engine";
import { installDemoApi } from "@/lib/demo/mockApi";
import { DEMO_STAGES, seedStage } from "@/lib/demo/stages";
import type { RoleName } from "@/lib/unchased/types";

const START = DEMO_STAGES.findIndex((stage) => stage.id === "window");
const IDLE_NOTE = "Simulated in this browser. Nothing is sent";

/**
 * The demo is this bar. Everything under it is the real app, unchanged: the bar only decides
 * which point in a deal's life the app finds when it asks its API (answered in the browser,
 * see lib/demo). Switch between Brand and Creator with the app's own control.
 */
export function DemoFrame() {
  const engineRef = useRef<DemoEngine | null>(null);
  engineRef.current ??= new DemoEngine();
  const engine = engineRef.current;

  const [stage, setStage] = useState(START);
  // Bumped on every pick, so choosing the current stage again puts it back as it was.
  const [visit, setVisit] = useState(0);
  const [ready, setReady] = useState(false);
  const [note, setNote] = useState(IDLE_NOTE);
  const role = useRef<RoleName>("brand");
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const remove = installDemoApi(engine);
    seedStage(engine, START);
    setReady(true);
    return () => {
      remove();
      setReady(false);
    };
  }, [engine]);

  const pick = (index: number) => {
    seedStage(engine, index);
    setStage(index);
    setVisit((n) => n + 1);
  };

  const say = (text: string) => {
    setNote(text);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(IDLE_NOTE), 5000);
  };

  // Two kinds of link lead out of the app to things that do not exist here.
  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    const href = (event.target as HTMLElement).closest("a")?.getAttribute("href") ?? "";
    if (href.includes("explorer.solana.com")) {
      event.preventDefault();
      say("Explorer links are off here: a simulated transaction has no page to open");
    } else if (href.startsWith("/r/")) {
      event.preventDefault();
      engine.click(href.slice(3));
      say("Counted as a visit. In the live app this opens the brand's signup page");
    }
  };

  return (
    <div className="flex h-screen flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2 bg-ink px-5 py-2 text-white">
        <div className="flex min-w-0 items-baseline gap-3">
          <span className="text-sm font-medium">Demo</span>
          <span className="hidden text-xs text-white/70 sm:inline" role="status">
            {note}
          </span>
        </div>
        {/* Narrow screens: one dropdown. Wide screens: every stage on show. */}
        <select
          aria-label="Stage of the deal"
          value={stage}
          onChange={(event) => pick(Number(event.target.value))}
          className="h-8 min-w-0 flex-1 rounded-md border border-white/20 bg-ink px-2 text-[13px] text-white lg:hidden"
        >
          {DEMO_STAGES.map((item, index) => (
            <option key={item.id} value={index}>
              {item.label}
            </option>
          ))}
        </select>
        <nav aria-label="Stage of the deal" className="hidden min-w-0 flex-1 flex-wrap gap-1 lg:flex">
          {DEMO_STAGES.map((item, index) => (
            <button
              key={item.id}
              type="button"
              aria-current={index === stage ? "step" : undefined}
              onClick={() => pick(index)}
              className={`h-7 whitespace-nowrap rounded-md px-2.5 text-[13px] transition-colors duration-150 ease-out focus-visible:outline-white ${
                index === stage ? "bg-white font-medium text-ink" : "text-white/70 hover:bg-white/10 hover:text-white"
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <Link href="/" className="whitespace-nowrap text-[13px] text-white/70 underline decoration-white/30 underline-offset-4 hover:text-white">
          Live app
        </Link>
      </header>

      {/* The app scrolls inside this box and sizes itself to it through --app-h. */}
      <div
        className="min-h-0 flex-1 overflow-y-auto [container-type:size]"
        style={{ "--app-h": "100cqh" } as CSSProperties}
        onClickCapture={onClickCapture}
      >
        {ready && (
          <Dashboard
            key={visit}
            initialRole={role.current}
            onRoleChange={(next) => {
              role.current = next;
            }}
          />
        )}
      </div>
    </div>
  );
}
