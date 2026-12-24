import { useState } from 'react'

/**
 * Password input with an accessible Show/Hide toggle.
 * Parents should pass a `key` tied to the active portal/mode so password
 * visibility automatically resets back to hidden on any context switch.
 */
function PasswordField({
  id,
  name,
  label,
  value,
  onChange,
  autoComplete,
  disabled = false,
  required = false,
}) {
  const [visible, setVisible] = useState(false)

  return (
    <div className="mb-3">
      <label htmlFor={id} className="form-label fw-medium small text-dark mb-1">
        {label}
      </label>
      <div className="input-group">
        <input
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          className="form-control"
          autoComplete={autoComplete}
          value={value}
          onChange={onChange}
          disabled={disabled}
          required={required}
        />
        <button
          type="button"
          className="btn btn-outline-secondary px-3"
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={visible}
          onClick={() => setVisible((prev) => !prev)}
          disabled={disabled}
        >
          {visible ? 'Hide' : 'Show'}
        </button>
      </div>
    </div>
  )
}

export default PasswordField
