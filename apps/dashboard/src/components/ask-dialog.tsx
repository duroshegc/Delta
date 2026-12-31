"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactElement } from "react";

export type AskField = {
  name: string;
  label: string;
  type?: "text" | "email" | "number" | "textarea" | "select";
  value?: string;
  options?: Array<[value: string, label: string]>;
  hint?: string;
  /** Characters, after trimming */
  min?: number;
  max?: number;
};

export type Question = {
  title: string;
  text?: string;
  confirm: string;
  danger?: boolean;
  fields: AskField[];
};

type Answers = Record<string, string>;

/** Asks for what an action needs. Answers null when it is cancelled. */
export function useAsk(): [ReactElement | null, (question: Question) => Promise<Answers | null>] {
  const [question, setQuestion] = useState<Question | null>(null);
  const resolver = useRef<((answers: Answers | null) => void) | null>(null);

  const ask = useCallback((next: Question) => {
    resolver.current?.(null);
    setQuestion(next);
    return new Promise<Answers | null>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const answer = useCallback((answers: Answers | null) => {
    resolver.current?.(answers);
    resolver.current = null;
    setQuestion(null);
  }, []);

  return [question && <AskDialog key={question.title} question={question} onAnswer={answer} />, ask];
}

function AskDialog({ question, onAnswer }: { question: Question; onAnswer: (answers: Answers | null) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const answers: Answers = {};
    for (const field of question.fields) {
      const input = event.currentTarget.elements.namedItem(field.name) as HTMLInputElement;
      const value = input.value.trim();
      if (value.length < (field.min ?? 1)) {
        input.setCustomValidity(`Write at least ${field.min ?? 1} characters`);
        input.reportValidity();
        return;
      }
      answers[field.name] = value;
    }
    onAnswer(answers);
  }

  return (
    <dialog
      ref={dialog}
      className="ask-dialog"
      aria-labelledby="ask-title"
      onCancel={(event) => {
        event.preventDefault();
        onAnswer(null);
      }}
    >
      <form onSubmit={submit}>
        <h2 id="ask-title">{question.title}</h2>
        {question.text && <p className="body-copy">{question.text}</p>}
        {question.fields.map((field, index) => {
          const shared = {
            name: field.name,
            defaultValue: field.value ?? "",
            required: true,
            autoFocus: index === 0,
            onInput: (event: FormEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
              event.currentTarget.setCustomValidity(""),
          };
          return (
            <label className="field" key={field.name}>
              <span>{field.label}</span>
              {field.type === "textarea" ? (
                <textarea {...shared} rows={4} maxLength={field.max ?? 500} />
              ) : field.type === "select" ? (
                <select {...shared}>
                  {field.options?.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              ) : (
                <input {...shared} type={field.type ?? "text"} step={field.type === "number" ? 1 : undefined} maxLength={field.max} autoComplete="off" />
              )}
              {field.hint && <small className="muted">{field.hint}</small>}
            </label>
          );
        })}
        <div className="ask-actions">
          <button className="secondary-action" type="button" onClick={() => onAnswer(null)}>Cancel</button>
          <button className={question.danger ? "primary-inline danger" : "primary-inline"} type="submit">{question.confirm}</button>
        </div>
      </form>
    </dialog>
  );
}
