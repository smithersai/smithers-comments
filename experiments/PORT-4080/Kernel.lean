/-!
# Comment-seal kernel

`certify l a b` accepts only when `a` and `b` have the same canonical code stream: every byte that is
not whitespace or an inert comment, plus where line breaks (and, for Python, indentation) fall.
Anything this lexer cannot decide with certainty is `fail`, never a guess.
-/
namespace Seal

inductive Lang | ts | js | go | py
  deriving DecidableEq, Repr

/-- What precedes the cursor: decides whether `/` divides or opens a regular expression. -/
inductive Cls | start | operand | word | unk
  deriving DecidableEq, Repr

inductive Frame | paren (after : Cls) | brace | tmpl
  deriving DecidableEq, Repr

/-- Python f-string scanner: replacement-field depth, nested quote, run of closing quotes. -/
structure FS where
  q : UInt8
  triple : Bool
  depth : Nat := 0
  inner : UInt8 := 0
  run : Nat := 0
  opened : Bool := false
  esc : Bool := false
  deriving DecidableEq, Repr

inductive Mode
  | code | slash | line | block | star | shebang
  | str (q : UInt8) | strEsc (q : UInt8) | raw
  | tmpl | tmplEsc | dollar
  | regex | regexEsc | rcls | rclsEsc
  | amb | ambSlash | lt (risk : Bool)
  | q1 (q : UInt8) (f : Bool) | q2 (q : UInt8) (f : Bool)
  | tri (q : UInt8) (run : Nat) | triEsc (q : UInt8)
  | fstr (f : FS)
  | cont
  | fail (why : Nat)
  deriving DecidableEq, Repr

structure Ctl where
  mode : Mode := .code
  gap : UInt8 := 0
  ws : ByteArray := .empty
  com : ByteArray := .empty
  comNl : Bool := false
  cls : Cls := .start
  stack : List Frame := []
  joined : Bool := false

/-- The only ways a step may write. There is no constructor that removes output. -/
inductive Emit | none | byte (b : UInt8) | arr (a : ByteArray)

def Emit.apply (out : ByteArray) : Emit → ByteArray
  | .none => out
  | .byte b => out.push b
  | .arr a => out ++ a

def whyText : Nat → String
  | 1 => "line break inside a string"
  | 2 => "line break inside a regular expression"
  | 3 => "`/` could be division or a regular expression"
  | 4 => "JSX is not supported"
  | 5 => "HTML-style comment"
  | 6 => "unbalanced brackets"
  | 7 => "cgo preamble comment is code"
  | 8 => "example Output comment is a test expectation"
  | 9 => "nested quoting in an f-string"
  | 10 => "blank or comment line after a line continuation"
  | 11 => "file ends inside a token"
  | 12 => "NUL, lone CR or Unicode line separator"
  | _ => "refused"

@[inline] def isIdent (b : UInt8) : Bool :=
  (97 ≤ b && b ≤ 122) || (65 ≤ b && b ≤ 90) || (48 ≤ b && b ≤ 57) || b == 95 || b == 36 || b ≥ 128

def Lang.ecma : Lang → Bool | .ts | .js => true | _ => false

def bad (c : Ctl) (why : Nat) : Ctl × Emit := ({ c with mode := .fail why }, .none)

/-! ## Comments that are not inert -/

def sharedMarks : List String :=
  ["SPDX-License", "Copyright", "copyright", "@license", "@preserve", "#region", "#endregion"]
def ecmaMarks : List String :=
  ["@ts-", "<reference", "<amd", "@jsx", "#__", "@__", "eslint", "prettier-", "biome-", "oxlint", "dprint-",
   "tslint:", "webpack", "@vite", "istanbul", "c8 ", "v8 ", "sourceMappingURL", "sourceURL", "@internal",
   "-environment", "@flow", "@swc", "turbopack"]
def goMarks : List String :=
  ["go:", "+build", "//line ", "/*line ", "//export ", "//extern ", "nolint", "#nosec", "Code generated"]
def pyMarks : List String :=
  ["#!", "coding:", "coding=", "type:", "noqa", "pyright", "mypy", "pylint", "fmt:", "yapf", "isort", "pragma",
   "nosec", "ruff", "flake8", "cython:", "distutils:"]

def table (marks : List String) : Array (List ByteArray) :=
  marks.foldl (init := Array.replicate 256 []) fun t m =>
    let bytes := m.toUTF8
    t.modify (bytes.get! 0).toNat (bytes :: ·)

def ecmaTable := table (sharedMarks ++ ecmaMarks)
def goTable := table (sharedMarks ++ goMarks)
def pyTable := table (sharedMarks ++ pyMarks)

def matchAt (text needle : ByteArray) (i : Nat) : Bool :=
  i + needle.size ≤ text.size && (List.range needle.size).all fun k => text.get! (i + k) == needle.get! k

def isMark (l : Lang) (com : ByteArray) : Bool :=
  let t := match l with | .ts | .js => ecmaTable | .go => goTable | .py => pyTable
  com.size.any fun i _ => match t[(com.get! i).toNat]! with
    | [] => false
    | ns => ns.any (matchAt com · i)

/-- `go test` compares a trailing `// Output:` comment with what the example prints. -/
def isGoOutput (com : ByteArray) : Bool :=
  let text := (String.fromUTF8? (com.extract 2 (min com.size 64))).getD ""
  let text := text.trimAsciiStart.toString.toLower
  text.startsWith "output:" || text.startsWith "unordered output:"

/-! ## Classifying `/` -/

def wordStart (out : ByteArray) : Nat → Nat
  | 0 => 0
  | i + 1 => if isIdent (out.get! i) then wordStart out i else i + 1

def skipGap (out : ByteArray) : Nat → Nat
  | 0 => 0
  | i + 1 => if out.get! i == 32 || out.get! i == 10 then skipGap out i else i + 1

/-- The identifier that ends the output, or `none` when it is a property name such as `x.return`. -/
def lastWord (out : ByteArray) : Option String :=
  let s := wordStart out out.size
  let p := skipGap out s
  if out.size - s > 10 || (p > 0 && out.get! (p - 1) == 46) then none
  else String.fromUTF8? (out.extract s out.size)

def resolve (cls : Cls) (out : ByteArray) : Cls :=
  if cls = .word then
    match lastWord out with
    | some w =>
      if ["return", "typeof", "case", "throw", "void", "delete", "in", "instanceof", "else", "do", "new", "default"].contains w
      then .start
      else if ["of", "yield", "await"].contains w then .unk
      else .operand
    | none => .operand
  else cls

/-- What follows the `)` matching this `(`: `if (x) /re/` against `f(x) / 2`. -/
def parenAfter (cls : Cls) (out : ByteArray) : Cls :=
  match cls with
  | .word => match lastWord out with
    | some w => if ["if", "while", "for", "with"].contains w then .start
                else if w == "await" then .unk else .operand
    | none => .operand
  | .unk => .unk
  | _ => .operand

def clsOf (old : Cls) (b : UInt8) : Cls :=
  if isIdent b then .word
  else match b with
    | 93 | 34 | 39 | 96 => .operand
    | 40 | 44 | 59 | 91 | 38 | 124 | 63 | 58 | 126 | 94 | 42 | 37 | 60 | 61 | 123 => .start
    | 33 => if old = .start then .start else .unk
    | _ => .unk

/-! ## The machine -/

/-- Emits `b` after the pending gap. -/
@[inline] def sig (c : Ctl) (out : ByteArray) (b : UInt8) (mode : Mode) (cls : Cls) : Ctl × Emit :=
  if c.gap == 0 && c.ws.isEmpty then
    ({ c with mode, cls, joined := false }, .byte b)
  else
    let lead : ByteArray :=
      if out.isEmpty then c.ws else if c.gap == 2 then ByteArray.empty.push 10 ++ c.ws else .empty |>.push 32
    ({ c with mode, cls, joined := false, gap := 0, ws := .empty }, .arr (lead.push b))

def newline (c : Ctl) : Ctl × Emit :=
  if c.joined then bad c 10
  else ({ c with mode := .code, gap := 2, ws := .empty, com := .empty, comNl := false }, .none)

/-- One byte outside every literal and comment. -/
def codeB (l : Lang) (c : Ctl) (out : ByteArray) (b : UInt8) : Ctl × Emit :=
  if isIdent b then
    if c.gap == 0 && c.ws.isEmpty && c.cls = .word && c.mode = .code && !c.joined then (c, .byte b)
    else sig c out b .code .word
  else if b == 10 then newline c
  else if b == 32 || b == 9 || b == 13 then
    let gap := if c.gap == 2 then 2 else 1
    let ws := if l = .py && (c.gap == 2 || out.isEmpty) && b != 13 then c.ws.push b else c.ws
    ({ c with mode := .code, gap, ws }, .none)
  else match l with
    | .py =>
      if b == 35 then
        if c.joined then bad c 10 else ({ c with mode := .line, com := ByteArray.empty.push b }, .none)
      else if b == 34 || b == 39 then
        let f := c.gap == 0 && c.cls = .word && match lastWord out with
          | some w => ["f", "F", "t", "T", "fr", "Fr", "fR", "FR", "rf", "rF", "Rf", "RF",
                       "tr", "Tr", "tR", "TR", "rt", "rT", "Rt", "RT"].contains w
          | none => false
        sig c out b (.q1 b f) .operand
      else if b == 92 then sig c out b .cont .unk
      else sig c out b .code .unk
    | .go =>
      if b == 47 then ({ c with mode := .slash }, .none)
      else if b == 34 || b == 39 then sig c out b (.str b) .operand
      else if b == 96 then sig c out b .raw .operand
      else sig c out b .code .unk
    | _ =>
      if b == 47 then ({ c with mode := .slash }, .none)
      else if b == 34 || b == 39 then sig c out b (.str b) .operand
      else if b == 96 then sig c out b .tmpl .operand
      else if b == 35 && out.isEmpty && c.gap == 0 then sig c out b .shebang .start
      else if b == 40 then sig { c with stack := .paren (parenAfter c.cls out) :: c.stack } out b .code .start
      else if b == 41 then match c.stack with
        | .paren after :: rest => sig { c with stack := rest } out b .code after
        | _ => bad c 6
      else if b == 123 then sig { c with stack := .brace :: c.stack } out b .code .start
      else if b == 125 then match c.stack with
        | .brace :: rest => sig { c with stack := rest } out b .code .unk
        | .tmpl :: rest => sig { c with stack := rest } out b .tmpl .operand
        | _ => bad c 6
      else if b == 60 then sig c out b (.lt (l = .js && resolve c.cls out != .operand)) .start
      else if b == 62 && out.size ≥ 2 && c.gap == 0 && out.get! (out.size - 1) == 45 && out.get! (out.size - 2) == 45
          && (out.size == 2 || out.get! (out.size - 3) == 10) then bad c 5
      else sig c out b .code (clsOf c.cls b)

def regexB (c : Ctl) (b : UInt8) : Ctl × Emit :=
  if b == 10 then bad c 2
  else if b == 92 then ({ c with mode := .regexEsc }, .byte b)
  else if b == 91 then ({ c with mode := .rcls }, .byte b)
  else if b == 47 then ({ c with mode := .code, cls := .operand }, .byte b)
  else ({ c with mode := .regex }, .byte b)

/-- Undecidable `/`: keep the rest of the line verbatim, valid under both readings, or refuse. -/
def ambB (c : Ctl) (b : UInt8) : Ctl × Emit :=
  if b == 10 then newline { c with cls := .unk }
  else if [34, 39, 96, 40, 41, 123, 125, 60].contains b then bad c 3
  else if b == 47 then ({ c with mode := .ambSlash }, .byte b)
  else ({ c with mode := .amb }, .byte b)

/-- Ends a comment: nothing if inert, verbatim if some tool reads it. -/
def endComment (l : Lang) (c : Ctl) (out : ByteArray) (com : ByteArray) : Ctl × Emit :=
  if l = .go && isGoOutput com then bad c 8
  else if isMark l com then
    let (c', e) := sig c out 32 .code (if c.cls = .word then .unk else c.cls)
    ({ c' with com := .empty, comNl := false, gap := 1 },
      match e with | .arr a => .arr (a ++ com) | _ => .arr (ByteArray.empty.push 32 ++ com))
  else ({ c with mode := .code, com := .empty, comNl := false,
                 gap := if c.comNl || c.gap == 2 then 2 else 1 }, .none)

def fstrB (c : Ctl) (f : FS) (b : UInt8) : Ctl × Emit :=
  let go (f : FS) : Ctl × Emit := ({ c with mode := .fstr f }, .byte b)
  let done : Ctl × Emit := ({ c with mode := .code, cls := .operand }, .byte b)
  if f.esc && b != 123 && b != 125 then go { f with esc := b == 13 }
  else if f.triple && b == f.q then
    if f.run == 2 then (if f.depth == 0 then done else bad c 9)
    else if f.inner != 0 && f.inner != f.q then bad c 9
    else go { f with run := f.run + 1, opened := false }
  else
    -- one closing-style quote inside a field of a triple-quoted f-string opens or closes a nested string
    let f := if f.run == 1 && f.depth > 0 then { f with inner := if f.inner == 0 then f.q else 0 } else f
    let f := { f with run := 0, esc := false }
    if b == f.q then (if f.depth == 0 then done else bad c 9)
    else if b == 10 && !f.triple then bad c 1
    else if b == 92 then (if f.depth == 0 then go { f with esc := true } else bad c 9)
    else if f.depth == 0 then (if b == 123 then go { f with depth := 1, opened := true } else go f)
    else if f.inner != 0 then
      if b == 123 || b == 125 then bad c 9
      else if b == f.inner then go { f with inner := 0 } else go f
    else if b == 123 then
      (if f.opened then go { f with depth := 0, opened := false } else go { f with depth := f.depth + 1 })
    else if b == 125 then go { f with depth := f.depth - 1, opened := false }
    else if b == 34 || b == 39 then go { f with inner := b, opened := false }
    else if b == 35 && f.triple then bad c 9
    else go { f with opened := false }

/-- One control step. It reads the output so far but can only append through `Emit`. -/
def ctl (l : Lang) (c : Ctl) (out : ByteArray) (b : UInt8) : Ctl × Emit :=
  match c.mode with
  | .code => codeB l c out b
  | .line =>
    if b == 10 then
      let (c', e) := endComment l c out c.com
      match c'.mode with
      | .fail _ => (c', e)
      | _ => ((newline c').1, e)
    else ({ c with com := c.com.push b }, .none)
  | .str q =>
    if b == q then
      if l = .go && q == 34 && out.size ≥ 2 && out.get! (out.size - 1) == 67 && out.get! (out.size - 2) == 34 then bad c 7
      else ({ c with mode := .code, cls := .operand }, .byte b)
    else if b == 92 then ({ c with mode := .strEsc q }, .byte b)
    else if b == 10 then bad c 1
    else (c, .byte b)
  | .strEsc q => ({ c with mode := if b == 13 then .strEsc q else .str q }, .byte b)
  | .slash =>
    if b == 47 then ({ c with mode := .line, com := (ByteArray.empty.push 47).push 47 }, .none)
    else if b == 42 then ({ c with mode := .block, com := (ByteArray.empty.push 47).push 42 }, .none)
    else if l.ecma then
      -- the slash itself, then `b` under the reading that the previous token selects
      let cls := resolve c.cls out
      let (c', e) := sig c out 47 .code .start
      let lead := e.apply .empty
      let (c'', e') := match cls with
        | .operand => codeB l c' (out ++ lead) b
        | .start => regexB c' b
        | _ => ambB c' b
      (c'', .arr (e'.apply lead))
    else
      let (c', e) := sig c out 47 .code .unk
      let lead := e.apply .empty
      let (c'', e') := codeB l c' (out ++ lead) b
      (c'', .arr (e'.apply lead))
  | .block =>
    ({ c with com := c.com.push b, comNl := c.comNl || b == 10, mode := if b == 42 then .star else .block }, .none)
  | .star =>
    if b == 47 then endComment l c out (c.com.push b)
    else ({ c with com := c.com.push b, comNl := c.comNl || b == 10, mode := if b == 42 then .star else .block }, .none)
  | .shebang => if b == 10 then newline c else (c, .byte b)
  | .raw => if b == 96 then ({ c with mode := .code }, .byte b) else (c, .byte b)
  | .tmpl =>
    if b == 96 then ({ c with mode := .code, cls := .operand }, .byte b)
    else if b == 92 then ({ c with mode := .tmplEsc }, .byte b)
    else if b == 36 then ({ c with mode := .dollar }, .byte b)
    else (c, .byte b)
  | .tmplEsc => ({ c with mode := .tmpl }, .byte b)
  | .dollar =>
    if b == 123 then ({ c with mode := .code, cls := .start, stack := .tmpl :: c.stack }, .byte b)
    else if b == 36 then (c, .byte b)
    else if b == 96 then ({ c with mode := .code, cls := .operand }, .byte b)
    else if b == 92 then ({ c with mode := .tmplEsc }, .byte b)
    else ({ c with mode := .tmpl }, .byte b)
  | .regex => regexB c b
  | .regexEsc => if b == 10 then bad c 2 else ({ c with mode := .regex }, .byte b)
  | .rcls =>
    if b == 10 then bad c 2
    else ({ c with mode := if b == 92 then .rclsEsc else if b == 93 then .regex else .rcls }, .byte b)
  | .rclsEsc => if b == 10 then bad c 2 else ({ c with mode := .rcls }, .byte b)
  | .amb => ambB c b
  | .ambSlash => if b == 47 || b == 42 then bad c 3 else ambB c b
  | .lt risk =>
    if b == 33 then bad c 5
    else if b == 60 then sig c out b .code .start
    else if risk && (isIdent b || b == 62 || b == 32 || b == 10 || b == 13 || b == 9 || b == 47) then bad c 4
    else codeB l { c with mode := .code } out b
  | .q1 q f =>
    if b == q then ({ c with mode := .q2 q f }, .byte b)
    else if f then fstrB c { q, triple := false } b
    else if b == 92 then ({ c with mode := .strEsc q }, .byte b)
    else if b == 10 then bad c 1
    else ({ c with mode := .str q }, .byte b)
  | .q2 q f =>
    if b == q then ({ c with mode := if f then .fstr { q, triple := true } else .tri q 0 }, .byte b)
    else codeB l { c with mode := .code } out b
  | .tri q run =>
    if b == q then (if run == 2 then ({ c with mode := .code, cls := .operand }, .byte b)
                    else ({ c with mode := .tri q (run + 1) }, .byte b))
    else if b == 92 then ({ c with mode := .triEsc q }, .byte b)
    else if run == 0 then (c, .byte b) else ({ c with mode := .tri q 0 }, .byte b)
  | .triEsc q => ({ c with mode := .tri q 0 }, .byte b)
  | .fstr f => fstrB c f b
  | .cont =>
    if b == 13 then (c, .none)
    else if b == 10 then ({ c with mode := .code, joined := true }, .byte b)
    else bad c 10
  | .fail _ => (c, .none)

structure St where
  c : Ctl := {}
  out : ByteArray := .empty

@[inline] def step (l : Lang) (s : St) (b : UInt8) : St :=
  let r := ctl l s.c s.out b
  ⟨r.1, r.2.apply s.out⟩

/-- Specification: a fold over the bytes. -/
def run (l : Lang) (s : St) (bytes : List UInt8) : St := bytes.foldl (step l) s

/-- Implementation: an index loop over the packed buffer. -/
def loop (l : Lang) (src : ByteArray) (i : Nat) (s : St) : St :=
  if h : i < src.size then loop l src (i + 1) (step l s src[i]) else s
termination_by src.size - i

/-- Bytes whose line-break meaning differs between tools. -/
def clean (l : Lang) (src : ByteArray) : Bool :=
  src.size.all fun i _ =>
    let b := src.get! i
    if b == 0 then false
    else if b == 13 then i + 1 < src.size && src.get! (i + 1) == 10
    else if b == 226 && l.ecma then
      !(i + 2 < src.size && src.get! (i + 1) == 128 && (src.get! (i + 2) == 168 || src.get! (i + 2) == 169))
    else true

/-- Canonical code stream, or the reason this file is refused. -/
def canon (l : Lang) (src : ByteArray) : Except Nat ByteArray :=
  if clean l src then
    let s := step l (loop l src 0 { out := .emptyWithCapacity src.size }) 10
    match s.c.mode with
    | .fail w => .error w
    | .code => if s.c.stack.isEmpty then .ok s.out else .error 6
    | _ => .error 11
  else .error 12

def eqFrom (a b : ByteArray) (i : Nat) : Bool :=
  if h : i < a.size ∧ i < b.size then a[i]'h.1 == b[i]'h.2 && eqFrom a b (i + 1) else true
termination_by a.size - i

def same (a b : ByteArray) : Bool := a.size == b.size && eqFrom a b 0

inductive Verdict | sealed | changed | refused (why : Nat)
  deriving DecidableEq, Repr

def certify (l : Lang) (a b : ByteArray) : Verdict :=
  match canon l a, canon l b with
  | .ok x, .ok y => if same x y then .sealed else .changed
  | .error w, _ | _, .error w => .refused w

end Seal
