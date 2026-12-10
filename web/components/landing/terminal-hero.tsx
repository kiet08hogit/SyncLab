"use client";

import { useEffect, useRef, useState } from "react";

import styles from "./terminal-hero.module.css";

const VIDEO = "/videos/hero-terminal.mp4";
const POSTER = "/videos/hero-terminal-poster.webp";

/** The looping terminal run behind the hero. Stays on its poster for reduced motion. */
export function TerminalHero() {
  const video = useRef<HTMLVideoElement>(null);
  const [motion, setMotion] = useState<"full" | "reduced">("reduced");

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setMotion(media.matches ? "reduced" : "full");
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const film = video.current;
    if (!film || motion === "reduced") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) film.play().catch(() => {});
      else film.pause();
    });
    observer.observe(film);
    return () => {
      observer.disconnect();
      film.pause();
    };
  }, [motion]);

  return (
    <div className={styles.band} aria-hidden="true" data-terminal-hero data-motion={motion}>
      <video
        ref={video}
        className={styles.film}
        src={motion === "full" ? VIDEO : undefined}
        poster={POSTER}
        muted
        loop
        playsInline
        preload="none"
      />
    </div>
  );
}
