// Number of on-screen windows (layer 0) owned by the given pids. Used by run-as-node-start.sh.
import CoreGraphics
import Foundation
let pids = Set(CommandLine.arguments.dropFirst().compactMap { Int32($0) })
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
let n = list.filter { pids.contains(($0[kCGWindowOwnerPID as String] as? Int32) ?? -1) && (($0[kCGWindowLayer as String] as? Int) ?? 1) == 0 }.count
print(n)
