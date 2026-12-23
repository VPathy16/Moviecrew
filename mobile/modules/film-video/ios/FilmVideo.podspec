Pod::Spec.new do |s|
  s.name           = 'FilmVideo'
  s.version        = '1.0.0'
  s.summary        = 'Exact frame stills and film export for MovieCrew'
  s.description    = s.summary
  s.license        = 'Proprietary'
  s.author         = 'MovieCrew'
  s.homepage       = 'https://github.com/VPathy16/Moviecrew'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
