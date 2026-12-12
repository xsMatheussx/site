import styles from "../producer/Producer.module.css";

export type ChecklistStep = {
  label: string;
  hint: string;
  done: boolean;
};

/** Checklist de primeiros passos do produtor. */
export default function OnboardingChecklist({ steps }: { steps: ChecklistStep[] }) {
  const done = steps.filter((step) => step.done).length;
  const complete = steps.length > 0 && done === steps.length;
  return (
    <section className={styles.checklist} aria-label="Checklist para começar a vender">
      <div className={styles.checklistHead}>
        <div>
          <span className={styles.eyebrow}>PRIMEIROS PASSOS</span>
          <h2>{complete ? "Operação pronta para vender" : "Checklist para começar a vender"}</h2>
        </div>
        <span className={styles.checklistProgress}>
          {done} de {steps.length} concluídos
        </span>
      </div>
      <div className={styles.checklistBar} aria-hidden="true">
        <span style={{ width: `${steps.length ? (done / steps.length) * 100 : 0}%` }} />
      </div>
      <ol className={styles.checklistSteps}>
        {steps.map((step, index) => (
          <li
            key={step.label}
            className={`${styles.checklistStep} ${step.done ? styles.checklistDone : ""}`}
          >
            <span className={styles.checklistMark} aria-hidden="true">
              {step.done ? "✓" : index + 1}
            </span>
            <span>
              <strong>{step.label}</strong>
              {step.done ? "Concluído." : step.hint}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
