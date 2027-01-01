import Kernel
open Seal

def langOf (path : String) : Option Lang :=
  let ends (xs : List String) := xs.any fun x => path.endsWith x
  if ends [".ts", ".mts", ".cts"] then some .ts
  else if ends [".tsx", ".js", ".jsx", ".mjs", ".cjs"] then some .js
  else if ends [".go"] then some .go
  else if ends [".py"] then some .py
  else none

def check (path : String) (a b : ByteArray) : String :=
  match langOf path with
  | none => "refused\tunsupported language"
  | some l => match certify l a b with
    | .sealed => "sealed"
    | .changed => "changed"
    | .refused w => s!"refused\t{whyText w}"

/-- Comment positions, as a hint for the untrusted proposer. Nothing trusts this output. -/
def spans (l : Lang) (src : ByteArray) : String := Id.run do
  let mut s : St := {}
  let mut open? : Option (Nat × Nat) := none
  let mut acc := ""
  for i in [0:src.size + 1] do
    let b := if i < src.size then src.get! i else 10
    let before := s.c.mode
    let size := s.out.size
    s := step l s b
    match before, s.c.mode with
    | .slash, .line | .slash, .block => open? := some (i - 1, size)
    | .code, .line => open? := some (i, size)
    | .line, .code | .star, .code =>
      if let some (start, size) := open? then
        if s.out.size == size then acc := acc ++ s!" {start}:{if before == .line then i else i + 1}"
      open? := none
    | _, _ => pure ()
  return acc

partial def readExactly (h : IO.FS.Stream) (n : Nat) (acc : ByteArray := .empty) : IO ByteArray := do
  if acc.size ≥ n then return acc
  let part ← h.read (n - acc.size).toUSize
  if part.isEmpty then throw <| IO.userError "truncated request"
  readExactly h n (acc ++ part)

/-- `check<TAB>path<TAB>n<TAB>m` is followed by n + m bytes, `spans<TAB>path<TAB>n` by n bytes. -/
partial def serve (input output : IO.FS.Stream) : IO Unit := do
  let line ← input.getLine
  if line.isEmpty then return
  let reply ← match (line.dropEndWhile (· == '\n')).toString.splitOn "\t" with
    | ["check", path, n, m] =>
      let a ← readExactly input n.toNat!
      let b ← readExactly input m.toNat!
      pure (check path a b)
    | ["spans", path, n] =>
      let src ← readExactly input n.toNat!
      match langOf path with
      | none => pure "refused\tunsupported language"
      | some l => match canon l src with
        | .error w => pure s!"refused\t{whyText w}"
        | .ok _ => pure ("ok" ++ spans l src)
    | _ => throw <| IO.userError "bad request"
  output.putStrLn reply
  serve input output

def main (args : List String) : IO UInt32 := do
  match args with
  | ["check", a, b] =>
    let r := check b (← IO.FS.readBinFile a) (← IO.FS.readBinFile b)
    IO.println r
    return if r == "sealed" then 0 else if r == "changed" then 1 else 2
  | ["batch"] =>
    serve (← IO.getStdin) (← IO.getStdout)
    return 0
  | ["canon", f] =>
    let some l := langOf f | return 2
    match canon l (← IO.FS.readBinFile f) with
    | .ok c => (← IO.getStdout).write c; return 0
    | .error w => IO.eprintln (whyText w); return 2
  | _ => IO.eprintln "usage: seal check BEFORE AFTER | seal canon FILE | seal batch"; return 64
