"use client";
import { useState, type InputHTMLAttributes } from "react";
import { Icon } from "./Icon";

/** Campo de contraseña con botón de ojo para mostrarla u ocultarla. */
export function PasswordField(props: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const [show, setShow] = useState(false);
  const { className = "field", ...rest } = props;
  return (
    <div className="relative">
      <input {...rest} type={show ? "text" : "password"} className={`${className} pr-12`} />
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-label={show ? "Ocultar contraseña" : "Mostrar contraseña"}
        aria-pressed={show}
        className="absolute inset-y-0 right-1 my-auto grid size-10 place-items-center rounded-full text-ink-soft hover:bg-paper-2 hover:text-ink"
      >
        <Icon name={show ? "eyeOff" : "eye"} size={20} />
      </button>
    </div>
  );
}
