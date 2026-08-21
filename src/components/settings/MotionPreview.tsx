import { useEffect } from "react";
import { motion, useAnimationControls } from "framer-motion";

import { useMotion } from "../../lib/MotionProvider";

/**
 * A small stand-in for the overlay that animates under the current settings.
 *
 * It exists because "cinematic" is not a word anyone can evaluate from a radio
 * button, and because changing motion otherwise means dismissing Settings to
 * see what you picked. Replays on every preset change — `replay` is the preset
 * name, so choosing one is what triggers the demonstration.
 *
 * ponytail: a fixed miniature rather than a live mirror of the real overlay.
 * A true mirror would mean rendering the whole tree twice; this shows the three
 * things that actually differ between presets — fade, travel and hover.
 */
export function MotionPreview({ replay }: { replay: string }) {
  const { shell, section, hoverLift, hoverTransition } = useMotion();
  const controls = useAnimationControls();

  useEffect(() => {
    controls.set("hidden");
    void controls.start("show");
  }, [replay, controls]);

  return (
    <motion.div
      variants={shell}
      initial="hidden"
      animate={controls}
      aria-hidden="true"
      className="flex flex-col gap-2 rounded-xl border p-3"
      style={{ background: "var(--panel-bg)", borderColor: "var(--panel-border)" }}
    >
      <motion.div variants={section} className="h-6 rounded-md bg-white/10" />
      <motion.div variants={section} className="flex gap-2">
        {[0, 1, 2, 3].map((i) => (
          <motion.div
            key={i}
            whileHover={hoverLift}
            transition={hoverTransition}
            className="h-10 flex-1 rounded-md"
            style={{ background: i === 0 ? "var(--accent-soft)" : "rgb(255 255 255 / 0.06)" }}
          />
        ))}
      </motion.div>
      <motion.div variants={section} className="h-3 w-2/3 rounded bg-white/[0.07]" />
    </motion.div>
  );
}

export default MotionPreview;
