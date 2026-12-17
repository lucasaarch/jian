require 'yaml'

arm64_path, x64_path, output_path = ARGV
raise 'Expected ARM64, x64, and output manifest paths.' unless output_path

arm64 = YAML.safe_load(File.read(arm64_path))
x64 = YAML.safe_load(File.read(x64_path))
raise 'macOS manifests have different versions.' unless arm64.fetch('version') == x64.fetch('version')

files = (arm64.fetch('files') + x64.fetch('files')).uniq { |file| file.fetch('url') }
arm64['files'] = files
arm64['path'] = files.first.fetch('url')
arm64['sha512'] = files.first.fetch('sha512')

File.write(output_path, YAML.dump(arm64))
