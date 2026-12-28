import ParamRepair

private def names (s : String) : List String :=
  (s.splitOn " ").filter (fun name => !name.isEmpty)

def main : IO Unit := do
  let input ← IO.getStdin
  repeat
    let line ← input.getLine
    if line.isEmpty then break
    let [params, tags] := line.trimAscii.toString.splitOn "|"
      | throw (IO.userError "expected parameter and tag lists")
    let result := ParamRepair.repair (names params) (names tags)
    IO.println ("=" ++ String.intercalate " " result)
