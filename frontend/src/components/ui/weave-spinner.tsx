import styles from "./weave-spinner.module.css";

type WeaveSpinnerProps = {
  size?: number;
  label?: string;
};

/** The supplied amber weave animation, scaled to fit the chat thread. */
export function WeaveSpinner({ size = 48, label = "Encore is preparing a response" }: WeaveSpinnerProps) {
  return (
    <span className={styles.wrapper} style={{ width: size, height: size }} role="status" aria-label={label}>
      <span className={styles.container} style={{ transform: `scale(${size / 160})` }} aria-hidden="true">
        <span className={`${styles.thread} ${styles.t1}`} />
        <span className={`${styles.thread} ${styles.t2}`} />
        <span className={`${styles.thread} ${styles.t3}`} />
        <span className={`${styles.thread} ${styles.t4}`} />
        <span className={styles.node} />
      </span>
    </span>
  );
}
