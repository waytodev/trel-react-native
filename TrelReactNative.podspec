require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "TrelReactNative"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://trel.to"
  s.license      = package["license"]
  s.authors      = { "Trel" => "hello@trel.to" }
  s.platforms    = { :ios => "13.0" }
  s.source       = { :git => "https://github.com/waytodev/trel-react-native.git", :tag => "v#{s.version}" }
  s.swift_version = "5.9"

  s.source_files = "ios/**/*.{h,m,mm,swift}"

  s.dependency "React-Core"
  s.dependency "Trel", "~> 0.2.3"
end
